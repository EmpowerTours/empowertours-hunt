import { getAddress, isAddress, type Hex } from "viem";
import { createSiweMessage } from "viem/siwe";

// ---------------------------------------------------------------------------
// Viky Markets wallet-link client (Hyperliquid venue).
//
// Lets a player link their main Mera passkey wallet to a Viky card by pasting
// the 8-consonant code shown on Viky's "Get backed" screen. The player signs
// one plain-text EIP-4361 (SIWE) message with their main passkey wallet —
// never the Mandate trading key — and submits the signature to Viky's link
// service. No transaction is sent and no funds or positions move.
// ---------------------------------------------------------------------------

export const VIKY_API_URL = "https://viky-markets-service.up.railway.app";
export const VIKY_DEFAULT_DOMAIN = "viky.me";
export const VIKY_HYPERLIQUID_CHAIN_ID = 999;
/** Viky's parser requires expirationTime === issuedAt + 10 minutes (600,000 ms). */
export const VIKY_LINK_TTL_MS = 600_000;
export const VIKY_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

export interface VikyClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface VikyLinkFrom {
  browser?: string;
  device?: string;
}

export interface VikyLinkRequest {
  code: string;
  /** Checksummed Viky card account address that asked for the link. */
  account: `0x${string}`;
  from?: VikyLinkFrom;
  askedAt?: string;
  cardId: number | null;
  cardName: string | null;
  team: string[];
}

export interface VikyNonceResponse {
  nonce: string;
  domain: string;
}

export interface PasskeyMessageSigner {
  address: string;
  signMessage: (message: string) => Promise<Hex>;
  end: () => void;
}

export class VikyApiError extends Error {
  readonly status: number;
  readonly gone: boolean;
  readonly rateLimited: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = "VikyApiError";
    this.status = status;
    this.gone = status === 404;
    this.rateLimited = status === 429;
  }
}

export class VikyWalletMismatchError extends Error {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string) {
    super(
      `Passkey signed as ${actual}, expected your main wallet ${expected}.`,
    );
    this.name = "VikyWalletMismatchError";
    this.expected = expected;
    this.actual = actual;
  }
}

function defaultBaseUrl(): string {
  const fromEnv =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_VIKY_API_URL
      : undefined;
  return (fromEnv && fromEnv.trim().replace(/\/+$/, "")) || VIKY_API_URL;
}

function filterConsonants(raw: string): string {
  let out = "";
  for (const ch of raw.toUpperCase()) {
    if (VIKY_CODE_ALPHABET.includes(ch)) out += ch;
  }
  return out;
}

/**
 * Format user input into Viky's XXXX-XXXX code format.
 * Also accepts a full pasted Viky link such as https://viky.me/link#BCDF-GHJK
 * or https://viky.me/link?code=BCDF-GHJK.
 */
export function extractVikyCode(raw: string): string {
  const trimmed = raw.trim();
  let candidate = trimmed;

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("#") || trimmed.includes("code=")) {
    try {
      const url = new URL(
        /^https?:\/\//i.test(trimmed) ? trimmed : `https://viky.me/${trimmed.replace(/^\/+/, "")}`,
      );
      const fromQuery = url.searchParams.get("code");
      const hash = url.hash.replace(/^#/, "");
      const fromHashQuery = new URLSearchParams(hash).get("code");
      const fromHashRaw = hash && !hash.includes("=") ? decodeURIComponent(hash) : null;
      candidate = fromQuery ?? fromHashQuery ?? fromHashRaw ?? trimmed;
    } catch {
      const afterHash = trimmed.split("#")[1];
      if (afterHash) candidate = afterHash;
    }
  }

  const letters = filterConsonants(candidate).slice(0, 8);
  return letters.length > 4 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : letters;
}

export function isValidVikyCode(code: string): boolean {
  return filterConsonants(code).length === 8;
}

/**
 * The exact plain-text statement Viky verifies for Hyperliquid wallet links.
 */
export function vikyHyperliquidStatement(vikyAccount: string): string {
  return `Link the Hyperliquid account of this wallet to the card of account ${getAddress(vikyAccount)}. The account stays on this card. It moves no funds and no positions.`;
}

/**
 * Build the exact EIP-4361 SIWE message Viky expects for a Hyperliquid link.
 */
export function buildVikyHyperliquidSiweMessage(params: {
  domain: string;
  uri: string;
  trader: string;
  account: string;
  nonce: string;
  issuedAt: Date;
}): string {
  const expirationTime = new Date(params.issuedAt.getTime() + VIKY_LINK_TTL_MS);
  return createSiweMessage({
    domain: params.domain,
    address: getAddress(params.trader),
    statement: vikyHyperliquidStatement(params.account),
    uri: params.uri,
    version: "1",
    chainId: VIKY_HYPERLIQUID_CHAIN_ID,
    nonce: params.nonce,
    issuedAt: params.issuedAt,
    expirationTime,
  });
}

async function vikyPost<T>(
  path: string,
  body: unknown,
  opts?: VikyClientOptions,
): Promise<T> {
  const baseUrl = (opts?.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, "");
  const fetchFn = opts?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new VikyApiError(
      "Viky did not answer. Try again in a moment.",
      0,
    );
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new VikyApiError(
      data.error ?? "Viky did not accept the request.",
      res.status,
    );
  }
  return data as T;
}

async function vikyGet<T>(
  path: string,
  opts?: VikyClientOptions,
): Promise<T> {
  const baseUrl = (opts?.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, "");
  const fetchFn = opts?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}${path}`, { cache: "no-store" });
  } catch {
    throw new VikyApiError(
      "Viky did not answer. Try again in a moment.",
      0,
    );
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new VikyApiError(
      data.error ?? "Viky did not answer. Try again in a moment.",
      res.status,
    );
  }
  return data as T;
}

interface RawOpenResponse {
  account?: string;
  from?: { browser?: string; device?: string };
  askedAt?: string;
  card?: number | null;
  team?: string[];
}

interface RawOffer {
  id?: number;
  name?: string;
}

/**
 * Look up a Viky link code and resolve the asking card's name when available.
 */
export async function openVikyLinkCode(
  rawCode: string,
  opts?: VikyClientOptions,
): Promise<VikyLinkRequest> {
  const code = extractVikyCode(rawCode);
  if (!isValidVikyCode(code)) {
    throw new VikyApiError("Enter the 8-letter code from Viky.", 400);
  }

  const raw = await vikyPost<RawOpenResponse>("/link-code/open", { code }, opts);
  if (!raw.account || !isAddress(raw.account)) {
    throw new VikyApiError("Viky returned an invalid account address.", 502);
  }

  const cardId = typeof raw.card === "number" ? raw.card : null;
  let cardName: string | null = null;

  if (cardId !== null) {
    try {
      const offers = await vikyGet<RawOffer[]>("/offers", opts);
      if (Array.isArray(offers)) {
        const match = offers.find((o) => o?.id === cardId);
        if (match?.name && match.name.trim()) {
          cardName = match.name.trim();
        }
      }
    } catch {
      // Best-effort lookup only: the checksummed account address is authoritative.
    }
  }

  return {
    code,
    account: getAddress(raw.account),
    from: raw.from,
    askedAt: raw.askedAt,
    cardId,
    cardName,
    team: Array.isArray(raw.team) ? raw.team : [],
  };
}

export async function fetchVikyNonce(
  opts?: VikyClientOptions,
): Promise<VikyNonceResponse> {
  const raw = await vikyGet<{ nonce?: string; domain?: string }>(
    "/link/nonce?fresh=1",
    opts,
  );
  if (!raw.nonce || typeof raw.nonce !== "string") {
    throw new VikyApiError("Viky did not return a link nonce.", 502);
  }
  const domain =
    typeof raw.domain === "string" && raw.domain.trim()
      ? raw.domain.trim()
      : VIKY_DEFAULT_DOMAIN;
  return { nonce: raw.nonce, domain };
}

export async function submitVikyLink(
  params: { code: string; message: string; signature: Hex },
  opts?: VikyClientOptions,
): Promise<unknown> {
  return vikyPost("/link-code/keep", params, opts);
}

/**
 * Full Viky link ceremony:
 * 1. Fetch a fresh nonce from Viky.
 * 2. Open the main Mera passkey wallet and verify it matches the signed-in wallet
 *    (never a Mandate trading key or a different passkey).
 * 3. Build and sign the exact EIP-4361 Hyperliquid link message.
 * 4. Submit the signature to Viky's /link-code/keep endpoint.
 */
export async function signAndSubmitVikyLink(params: {
  code: string;
  vikyAccount: string;
  expectedWallet: string;
  openPasskey: () => Promise<PasskeyMessageSigner>;
  now?: () => Date;
  opts?: VikyClientOptions;
}): Promise<{ message: string; signature: Hex; trader: `0x${string}` }> {
  const code = extractVikyCode(params.code);
  if (!isValidVikyCode(code)) {
    throw new VikyApiError("Enter the 8-letter code from Viky.", 400);
  }

  const expected = getAddress(params.expectedWallet);
  const { nonce, domain } = await fetchVikyNonce(params.opts);

  let signer: PasskeyMessageSigner | null = null;
  let message: string;
  let signature: Hex;
  let trader: `0x${string}`;

  try {
    signer = await params.openPasskey();
    trader = getAddress(signer.address);
    if (trader.toLowerCase() !== expected.toLowerCase()) {
      throw new VikyWalletMismatchError(expected, trader);
    }
    const issuedAt = (params.now ?? (() => new Date()))();
    message = buildVikyHyperliquidSiweMessage({
      domain,
      uri: `https://${domain}`,
      trader,
      account: params.vikyAccount,
      nonce,
      issuedAt,
    });
    signature = await signer.signMessage(message);
  } finally {
    signer?.end();
  }

  await submitVikyLink({ code, message, signature }, params.opts);
  return { message, signature, trader };
}

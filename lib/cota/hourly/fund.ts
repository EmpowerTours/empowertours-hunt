// Funding a Hyperliquid trading account from another chain, through NEAR
// Intents 1Click. The player sends USDC (or MON, see below) to a one-time
// deposit address and it arrives as USDC in the perps balance of their own
// Hyperliquid account, which has the same address as their passkey wallet.
// Cota never holds it.
//
// Proven live 2026-12-17: 6 USDC from Ethereum arrived as 5.68 in about four
// minutes. The flat fee was about 0.32 USDC.
//
// MON on Monad was added 2026-12-21 from a dry quote only (3,000 MON, $22.19,
// quoted 21.81 USDC); no MON has been sent through it yet. MON is a virtual
// asset where USDC arguably is not (see ./gate.ts), so that origin is
// `allowlistOnly`: it stays founder-only even when the board is public.

export const ONECLICK_URL = "https://1click.chaindefuser.com/v0";

/** Hyperliquid USDC, credited to the perps balance. */
export const HYPERLIQUID_USDC =
  "1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054";

interface OriginSpec {
  /** The chain, as the player reads it. */
  label: string;
  asset: string;
  token: "USDC" | "MON";
  decimals: number;
  /** Offered only to wallets on the real-money allowlist, whatever else is open. */
  allowlistOnly: boolean;
}

/** What a player can send, and from where. EVM only, so a refund can go back to the same address. */
export const ORIGINS = {
  base: {
    label: "Base",
    asset: "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
    token: "USDC",
    decimals: 6,
    allowlistOnly: false,
  },
  arbitrum: {
    label: "Arbitrum",
    asset: "nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near",
    token: "USDC",
    decimals: 6,
    allowlistOnly: false,
  },
  ethereum: {
    label: "Ethereum",
    asset: "nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near",
    token: "USDC",
    decimals: 6,
    allowlistOnly: false,
  },
  monad: {
    label: "Monad",
    asset: "nep245:v2_1.omni.hot.tg:143_2dmLwYWkCQKyTjeUPAsGJuiVLbFx",
    token: "USDC",
    decimals: 6,
    allowlistOnly: false,
  },
  mon: {
    label: "Monad",
    asset: "nep245:v2_1.omni.hot.tg:143_11111111111111111111",
    token: "MON",
    decimals: 18,
    allowlistOnly: true,
  },
} as const satisfies Record<string, OriginSpec>;

export type Origin = keyof typeof ORIGINS;
export const isOrigin = (x: unknown): x is Origin =>
  typeof x === "string" && Object.hasOwn(ORIGINS, x);

export const MIN_FUND_USDC = 12;
export const MAX_FUND_USDC = 500;
/** No MON amount above this is quoted; the dollar range is checked on the answer. */
export const MAX_FUND_MON = 1_000_000;
/** A MON quote that loses more than this share of its dollar value is refused. */
const MAX_MON_COST = 0.1;
/** How long the one-time address stays good. */
const ADDRESS_LIFE_MS = 2 * 3_600_000;

export class FundError extends Error {}

/** `amount` of a token in its smallest unit, exact to six decimal places. */
function baseUnits(amount: number, decimals: number): string {
  return (
    BigInt(Math.round(amount * 1e6)) *
    10n ** BigInt(decimals - 6)
  ).toString();
}

/**
 * The 1Click request for `amount` of the origin's token into `wallet`'s
 * Hyperliquid account. USDC is range-checked here; MON has no dollar value
 * until the bridge prices it, so its range is checked in readQuote.
 */
export function quoteRequest(
  origin: Origin,
  amount: number,
  wallet: string,
  nowMs: number,
) {
  const spec = ORIGINS[origin];
  if (spec.token === "USDC") {
    if (
      !Number.isFinite(amount) ||
      !(amount >= MIN_FUND_USDC) ||
      !(amount <= MAX_FUND_USDC)
    )
      throw new FundError(
        `amount must be between ${MIN_FUND_USDC} and ${MAX_FUND_USDC} USDC`,
      );
  } else if (
    !Number.isFinite(amount) ||
    !(amount >= 0.000001) ||
    !(amount <= MAX_FUND_MON)
  )
    throw new FundError("enter how much MON to send");
  return {
    dry: false,
    depositMode: "SIMPLE",
    swapType: "EXACT_INPUT",
    slippageTolerance: 100,
    originAsset: ORIGINS[origin].asset,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: HYPERLIQUID_USDC,
    amount: baseUnits(amount, spec.decimals),
    // A failed deposit goes back to the same address on the chain it came from.
    refundTo: wallet,
    refundType: "ORIGIN_CHAIN",
    recipient: wallet,
    recipientType: "DESTINATION_CHAIN",
    deadline: new Date(nowMs + ADDRESS_LIFE_MS).toISOString(),
  } as const;
}

export interface FundQuote {
  depositAddress: string;
  origin: Origin;
  /** How much of `token` the player sends. */
  send: number;
  token: OriginSpec["token"];
  arrivesUsdc: number;
  feeUsdc: number;
  waitSeconds: number;
  deadline: string;
}

/** What the player is shown, read from a 1Click answer. Throws if it is not usable. */
export function readQuote(origin: Origin, answer: unknown): FundQuote {
  const q = (answer as { quote?: Record<string, unknown> } | null)?.quote;
  const address = q?.depositAddress;
  const { token } = ORIGINS[origin];
  const send = Number(q?.amountInFormatted);
  const arrivesUsdc = Number(q?.amountOutFormatted);
  // What the player gives up, in dollars: the amount itself for USDC, the
  // bridge's own valuation for MON.
  const worthUsd = token === "USDC" ? send : Number(q?.amountInUsd);
  if (
    typeof address !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(address) ||
    !(send > 0) ||
    !(arrivesUsdc > 0) ||
    !(worthUsd > 0) ||
    !(arrivesUsdc <= worthUsd)
  )
    throw new FundError("the bridge did not return a usable deposit address");
  if (token === "MON") {
    if (!(worthUsd >= MIN_FUND_USDC) || !(worthUsd <= MAX_FUND_USDC))
      throw new FundError(
        `that MON is worth about $${worthUsd.toFixed(2)}; send between $${MIN_FUND_USDC} and $${MAX_FUND_USDC}`,
      );
    if (!(arrivesUsdc >= worthUsd * (1 - MAX_MON_COST)))
      throw new FundError(
        "the bridge's price for MON is poor right now; try again later",
      );
  }
  return {
    depositAddress: address,
    origin,
    send,
    token,
    arrivesUsdc,
    feeUsdc: Math.round((worthUsd - arrivesUsdc) * 100) / 100,
    waitSeconds: Number(q?.timeEstimate) || 0,
    deadline: String(q?.deadline ?? ""),
  };
}

export async function fetchQuote(
  origin: Origin,
  amount: number,
  wallet: string,
): Promise<FundQuote> {
  const res = await fetch(`${ONECLICK_URL}/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(quoteRequest(origin, amount, wallet, Date.now())),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok)
    throw new FundError("the bridge refused that amount; try another");
  return readQuote(origin, await res.json());
}

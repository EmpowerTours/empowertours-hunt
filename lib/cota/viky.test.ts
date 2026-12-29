import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getAddress, verifyMessage, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { parseSiweMessage } from "viem/siwe";
import {
  VIKY_HYPERLIQUID_CHAIN_ID,
  VIKY_LINK_TTL_MS,
  VikyApiError,
  VikyWalletMismatchError,
  buildVikyHyperliquidSiweMessage,
  extractVikyCode,
  isValidVikyCode,
  openVikyLinkCode,
  signAndSubmitVikyLink,
  vikyHyperliquidStatement,
} from "./viky";

// Test-only secp256k1 keys (never real funds).
const MAIN_KEY =
  "0x1111111111111111111111111111111111111111111111111111111111111111" as const;
const OTHER_KEY =
  "0x2222222222222222222222222222222222222222222222222222222222222222" as const;
const MAIN_ACCOUNT = privateKeyToAccount(MAIN_KEY);
const OTHER_ACCOUNT = privateKeyToAccount(OTHER_KEY);
const VIKY_CARD_ACCOUNT = getAddress(
  "0x7a250d5630b4cf539739df2c5dacb4c659f2488d",
);

const HYPERLIQUID_STATEMENT_RE =
  /^Link the Hyperliquid account of this wallet to the card of account (0x[0-9a-fA-F]{40})\. The account stays on this card\. It moves no funds and no positions\.$/;

interface RecordedKeep {
  code: string;
  message: string;
  signature: Hex;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

describe("lib/cota/viky code formatting", () => {
  it("extracts and formats raw codes and full Viky links", () => {
    expect(extractVikyCode("bcdfghjk")).toBe("BCDF-GHJK");
    expect(extractVikyCode("  bcdf - ghjk  ")).toBe("BCDF-GHJK");
    expect(extractVikyCode("https://viky.me/link#BCDF-GHJK")).toBe("BCDF-GHJK");
    expect(extractVikyCode("https://viky.me/link?code=bcdfghjk")).toBe("BCDF-GHJK");
    // Vowels and Y are excluded from Viky's consonant alphabet.
    expect(extractVikyCode("AEIOUYBCDFGHJK")).toBe("BCDF-GHJK");
    expect(isValidVikyCode("BCDF-GHJK")).toBe(true);
    expect(isValidVikyCode("BCDF-GHJ")).toBe(false);
  });

  it("builds the exact Hyperliquid SIWE message Viky expects", () => {
    const issuedAt = new Date("2026-12-29T08:00:00.000Z");
    const msg = buildVikyHyperliquidSiweMessage({
      domain: "viky.me",
      uri: "https://viky.me",
      trader: MAIN_ACCOUNT.address,
      account: VIKY_CARD_ACCOUNT,
      nonce: "abc123def456",
      issuedAt,
    });
    const parsed = parseSiweMessage(msg);
    expect(parsed.domain).toBe("viky.me");
    expect(parsed.uri).toBe("https://viky.me");
    expect(parsed.version).toBe("1");
    expect(parsed.chainId).toBe(VIKY_HYPERLIQUID_CHAIN_ID);
    expect(parsed.address).toBe(MAIN_ACCOUNT.address);
    expect(parsed.nonce).toBe("abc123def456");
    expect(parsed.statement).toBe(vikyHyperliquidStatement(VIKY_CARD_ACCOUNT));
    expect(parsed.statement).toMatch(HYPERLIQUID_STATEMENT_RE);
    expect(
      parsed.expirationTime!.getTime() - parsed.issuedAt!.getTime(),
    ).toBe(VIKY_LINK_TTL_MS);
  });
});

describe("lib/cota/viky against fake Viky HTTP service", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  let offersShouldFail = false;
  let forceRateLimit = false;
  const lastNonce = "nonce0123456789abcdef";
  const kept: RecordedKeep[] = [];

  beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/link/nonce") {
        return send(200, { nonce: lastNonce, domain: "viky.me" });
      }

      if (req.method === "GET" && url.pathname === "/offers") {
        if (offersShouldFail) return send(500, { error: "offers down" });
        return send(200, [{ id: 42, name: "Earvin Test Card" }]);
      }

      if (req.method === "POST" && url.pathname === "/link-code/open") {
        if (forceRateLimit) return send(429, { error: "Too many tries. Wait a moment." });
        const body = JSON.parse(await readBody(req)) as { code?: string };
        if (body.code === "BCDF-GHJK") {
          return send(200, {
            account: VIKY_CARD_ACCOUNT,
            from: { browser: "Safari", device: "iPhone" },
            askedAt: "2026-12-29T08:00:00.000Z",
            card: 42,
            team: ["offer:42"],
          });
        }
        return send(404, { error: "This code has expired." });
      }

      if (req.method === "POST" && url.pathname === "/link-code/keep") {
        const body = JSON.parse(await readBody(req)) as RecordedKeep;
        if (body.code !== "BCDF-GHJK") {
          return send(404, { error: "This code has expired." });
        }
        const parsed = parseSiweMessage(body.message);
        if (
          !parsed.address ||
          !parsed.statement ||
          !HYPERLIQUID_STATEMENT_RE.test(parsed.statement) ||
          parsed.chainId !== VIKY_HYPERLIQUID_CHAIN_ID ||
          parsed.nonce !== lastNonce ||
          parsed.domain !== "viky.me"
        ) {
          return send(400, { error: "Invalid link message." });
        }
        const ok = await verifyMessage({
          address: parsed.address,
          message: body.message,
          signature: body.signature,
        });
        if (!ok) return send(400, { error: "Signature mismatch." });
        kept.push(body);
        return send(200, { ok: true, venue: "hyperliquid", trader: parsed.address });
      }

      return send(404, { error: "Not found" });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  beforeEach(() => {
    offersShouldFail = false;
    forceRateLimit = false;
    kept.length = 0;
  });

  it("opens a valid code and resolves the card name", async () => {
    const req = await openVikyLinkCode("https://viky.me/link#bcdf-ghjk", { baseUrl });
    expect(req.code).toBe("BCDF-GHJK");
    expect(req.account).toBe(VIKY_CARD_ACCOUNT);
    expect(req.cardId).toBe(42);
    expect(req.cardName).toBe("Earvin Test Card");
    expect(req.from).toEqual({ browser: "Safari", device: "iPhone" });
  });

  it("still opens a valid code if /offers is unavailable", async () => {
    offersShouldFail = true;
    const req = await openVikyLinkCode("BCDF-GHJK", { baseUrl });
    expect(req.account).toBe(VIKY_CARD_ACCOUNT);
    expect(req.cardId).toBe(42);
    expect(req.cardName).toBeNull();
  });

  it("surfaces 404 expired code and 429 rate limit cleanly", async () => {
    await expect(openVikyLinkCode("JKLM-NPQR", { baseUrl })).rejects.toMatchObject({
      name: "VikyApiError",
      gone: true,
      status: 404,
    });
    forceRateLimit = true;
    await expect(openVikyLinkCode("BCDF-GHJK", { baseUrl })).rejects.toMatchObject({
      name: "VikyApiError",
      rateLimited: true,
      status: 429,
    });
  });

  it("signs with the main wallet, ends the passkey session, and passes fake Viky verification", async () => {
    let ended = false;
    const result = await signAndSubmitVikyLink({
      code: "BCDF-GHJK",
      vikyAccount: VIKY_CARD_ACCOUNT,
      expectedWallet: MAIN_ACCOUNT.address,
      openPasskey: async () => ({
        address: MAIN_ACCOUNT.address,
        signMessage: (message) => MAIN_ACCOUNT.signMessage({ message }),
        end: () => {
          ended = true;
        },
      }),
      now: () => new Date("2026-12-29T08:05:00.000Z"),
      opts: { baseUrl },
    });

    expect(ended).toBe(true);
    expect(result.trader).toBe(MAIN_ACCOUNT.address);
    expect(kept).toHaveLength(1);
    expect(kept[0].code).toBe("BCDF-GHJK");
    expect(kept[0].signature).toBe(result.signature);
  });

  it("refuses to submit if a different passkey wallet signs", async () => {
    let ended = false;
    await expect(
      signAndSubmitVikyLink({
        code: "BCDF-GHJK",
        vikyAccount: VIKY_CARD_ACCOUNT,
        expectedWallet: MAIN_ACCOUNT.address,
        openPasskey: async () => ({
          address: OTHER_ACCOUNT.address,
          signMessage: (message) => OTHER_ACCOUNT.signMessage({ message }),
          end: () => {
            ended = true;
          },
        }),
        opts: { baseUrl },
      }),
    ).rejects.toBeInstanceOf(VikyWalletMismatchError);

    expect(ended).toBe(true);
    expect(kept).toHaveLength(0);
  });

  it("rejects malformed codes before hitting the network", async () => {
    await expect(openVikyLinkCode("ABC", { baseUrl })).rejects.toBeInstanceOf(
      VikyApiError,
    );
  });
});

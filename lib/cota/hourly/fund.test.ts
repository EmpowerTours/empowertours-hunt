import { describe, expect, it } from "vitest";
import {
  FundError,
  HYPERLIQUID_USDC,
  isOrigin,
  ORIGINS,
  quoteRequest,
  readQuote,
} from "./fund";

const ME = "0xf2b34f91f67c267f750a2780e71e3733cbe5587a";

describe("quoteRequest", () => {
  it("sends to the player's own Hyperliquid account and refunds to the same address", () => {
    const r = quoteRequest("base", 30, ME, Date.parse("2026-12-18T10:00:00Z"));
    expect(r.recipient).toBe(ME);
    expect(r.refundTo).toBe(ME);
    expect(r.destinationAsset).toBe(HYPERLIQUID_USDC);
    expect(r.recipientType).toBe("DESTINATION_CHAIN");
    expect(r.amount).toBe("30000000");
    expect(r.dry).toBe(false);
    expect(r.deadline).toBe("2026-12-18T12:00:00.000Z");
  });
  it("refuses amounts outside the range", () => {
    for (const a of [0, -1, 11.99, 500.01, Number.NaN, Infinity])
      expect(() => quoteRequest("base", a, ME, 0)).toThrow(FundError);
  });
  it("asks for MON in wei and leaves its dollar range to the answer", () => {
    const r = quoteRequest("mon", 3000, ME, 0);
    expect(r.originAsset).toBe(ORIGINS.mon.asset);
    expect(r.amount).toBe("3000000000000000000000");
    expect(quoteRequest("mon", 0.5, ME, 0).amount).toBe("500000000000000000");
    for (const a of [0, -1, Number.NaN, Infinity, 1_000_001])
      expect(() => quoteRequest("mon", a, ME, 0)).toThrow(FundError);
  });
  it("marks MON, and only MON, as founder-only", () => {
    const only = Object.entries(ORIGINS)
      .filter(([, o]) => o.allowlistOnly)
      .map(([k]) => k);
    expect(only).toEqual(["mon"]);
  });
  it("knows its chains", () => {
    expect(isOrigin("monad")).toBe(true);
    expect(isOrigin("mon")).toBe(true);
    for (const x of ["solana", "", null, 3, "toString"])
      expect(isOrigin(x)).toBe(false);
  });
});

describe("readQuote", () => {
  const answer = {
    quote: {
      depositAddress: "0xD824535E69843462aC0ad771A63e3a569Ed8c506",
      amountInFormatted: "6.0",
      amountOutFormatted: "5.68291965",
      timeEstimate: 57,
      deadline: "2026-12-20T20:18:07.000Z",
    },
  };
  it("reads the live answer recorded on 2026-12-17", () => {
    expect(readQuote("ethereum", answer)).toEqual({
      depositAddress: "0xD824535E69843462aC0ad771A63e3a569Ed8c506",
      origin: "ethereum",
      send: 6,
      token: "USDC",
      arrivesUsdc: 5.68291965,
      feeUsdc: 0.32,
      waitSeconds: 57,
      deadline: "2026-12-20T20:18:07.000Z",
    });
  });
  it("refuses an answer without a usable address or with nonsense amounts", () => {
    for (const bad of [
      null,
      {},
      { quote: {} },
      { quote: { ...answer.quote, depositAddress: "0x12" } },
      { quote: { ...answer.quote, amountOutFormatted: "0" } },
      { quote: { ...answer.quote, amountOutFormatted: "7" } },
    ])
      expect(() => readQuote("base", bad)).toThrow(FundError);
  });
  const mon = {
    quote: {
      depositAddress: "0xD824535E69843462aC0ad771A63e3a569Ed8c506",
      amountInFormatted: "3000.0",
      amountInUsd: "22.193430000000",
      amountOutFormatted: "21.81255161",
      timeEstimate: 32,
      deadline: "2026-12-22T01:00:00.000Z",
    },
  };
  it("reads the MON dry quote recorded on 2026-12-21", () => {
    expect(readQuote("mon", mon)).toMatchObject({
      origin: "mon",
      send: 3000,
      token: "MON",
      arrivesUsdc: 21.81255161,
      feeUsdc: 0.38,
    });
  });
  it("refuses MON worth too little, too much, unpriced, or priced badly", () => {
    const q = (over: Record<string, unknown>) => ({
      quote: { ...mon.quote, ...over },
    });
    for (const bad of [
      q({ amountInUsd: "11.99", amountOutFormatted: "11.7" }),
      q({ amountInUsd: "500.01", amountOutFormatted: "495" }),
      q({ amountInUsd: undefined }),
      q({ amountOutFormatted: "19.9" }), // more than 10% lost
      q({ amountOutFormatted: "22.5" }), // more out than in
    ])
      expect(() => readQuote("mon", bad)).toThrow(FundError);
  });
});

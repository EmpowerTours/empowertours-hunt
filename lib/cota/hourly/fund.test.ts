import { describe, expect, it } from "vitest";
import {
  FundError,
  HYPERLIQUID_USDC,
  isOrigin,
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
  it("knows its chains", () => {
    expect(isOrigin("monad")).toBe(true);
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
      sendUsdc: 6,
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
});

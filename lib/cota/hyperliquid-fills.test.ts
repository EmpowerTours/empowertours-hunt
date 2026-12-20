import { describe, expect, it } from "vitest";
import {
  accountExplorerUrl,
  parseUserFills,
} from "@/lib/cota/hyperliquid-fills";

const H1 = "0x" + "a1".repeat(32);
const H2 = "0x" + "b2".repeat(32);

// A realistic BTC round trip on the hourly board, plus a short.
const OPEN_LONG = {
  coin: "BTC",
  px: "90000.0",
  sz: "0.001",
  side: "B",
  time: 1_790_000_000_000,
  startPosition: "0.0",
  dir: "Open Long",
  closedPnl: "0.0",
  hash: H1,
  oid: 1,
  crossed: true,
  fee: "0.0405",
  tid: 11,
  feeToken: "USDC",
};
const CLOSE_LONG = {
  ...OPEN_LONG,
  px: "90500.0",
  side: "A",
  time: 1_790_000_600_000,
  startPosition: "0.001",
  dir: "Close Long",
  closedPnl: "0.5",
  hash: H2,
  oid: 2,
  fee: "0.040725",
  tid: 12,
};

describe("parseUserFills", () => {
  it("returns an empty result for an empty list", () => {
    expect(parseUserFills([])).toEqual({
      fills: [],
      summary: { fillCount: 0, realisedUsd: 0, feesUsd: 0, netUsd: 0 },
      capped: false,
    });
  });

  it("parses a BTC open and close, newest first, with totals after fees", () => {
    const r = parseUserFills([OPEN_LONG, CLOSE_LONG]);
    expect(r.fills.map((f) => f.dir)).toEqual(["Close Long", "Open Long"]);
    const close = r.fills[0];
    expect(close).toMatchObject({
      id: "12",
      coin: "BTC",
      side: "sell",
      px: 90500,
      sz: 0.001,
      notionalUsd: 90.5,
      closedPnlUsd: 0.5,
      feeUsd: 0.040725,
      feeInUsd: true,
      timeMs: 1_790_000_600_000,
      hash: H2,
      txUrl: "https://app.hyperliquid.xyz/explorer/tx/" + H2,
    });
    expect(close.netUsd).toBeCloseTo(0.459275, 9);
    expect(r.fills[1].netUsd).toBeCloseTo(-0.0405, 9);
    expect(r.summary.fillCount).toBe(2);
    expect(r.summary.realisedUsd).toBeCloseTo(0.5, 9);
    expect(r.summary.feesUsd).toBeCloseTo(0.081225, 9);
    expect(r.summary.netUsd).toBeCloseTo(0.418775, 9);
  });

  it("sorts newest first regardless of input order", () => {
    const mid = { ...OPEN_LONG, time: 1_790_000_300_000, tid: 13 };
    const r = parseUserFills([mid, CLOSE_LONG, OPEN_LONG]);
    expect(r.fills.map((f) => f.timeMs)).toEqual([
      1_790_000_600_000, 1_790_000_300_000, 1_790_000_000_000,
    ]);
  });

  it("drops malformed rows and keeps partial ones with safe defaults", () => {
    const r = parseUserFills([
      null,
      "x",
      42,
      { ...OPEN_LONG, px: "abc" },
      { ...OPEN_LONG, sz: undefined },
      { ...OPEN_LONG, time: 0 },
      { ...OPEN_LONG, coin: "" },
      // Partial: no fee, no closedPnl, no hash, no dir, numeric px/sz.
      { coin: "ETH", px: 3000, sz: 0.01, side: "A", time: 1_790_000_900_000 },
    ]);
    expect(r.fills).toHaveLength(1);
    expect(r.fills[0]).toMatchObject({
      coin: "ETH",
      dir: "Sell",
      feeUsd: 0,
      feeToken: "USDC",
      closedPnlUsd: 0,
      hash: null,
      txUrl: null,
    });
    expect(r.summary.fillCount).toBe(1);
  });

  it("does not link placeholder zero hashes", () => {
    const r = parseUserFills([{ ...OPEN_LONG, hash: "0x" + "0".repeat(64) }]);
    expect(r.fills[0].txUrl).toBeNull();
  });

  it("leaves fees charged in another token out of the USD totals", () => {
    const r = parseUserFills([
      { ...CLOSE_LONG, fee: "0.2", feeToken: "HYPE" },
      OPEN_LONG,
    ]);
    expect(r.fills[0]).toMatchObject({ feeInUsd: false, feeToken: "HYPE" });
    expect(r.fills[0].netUsd).toBeCloseTo(0.5, 9);
    expect(r.summary.feesUsd).toBeCloseTo(0.0405, 9);
  });

  it("flags a capped response", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      ...OPEN_LONG,
      tid: i,
      time: 1_790_000_000_000 + i,
    }));
    expect(parseUserFills(rows).capped).toBe(true);
  });

  it("throws when the body is not a list", () => {
    expect(() => parseUserFills({ error: "nope" })).toThrow();
    expect(() => parseUserFills(null)).toThrow();
  });

  it("builds the account explorer link in lowercase", () => {
    expect(accountExplorerUrl("0xABCDEF" + "0".repeat(34))).toBe(
      "https://app.hyperliquid.xyz/explorer/address/0xabcdef" + "0".repeat(34),
    );
  });
});

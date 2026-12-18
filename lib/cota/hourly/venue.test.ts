import { describe, expect, it } from "vitest";
import { summarise, type Fill } from "./venue";

// The two fills of the live sell-now test on 2026-12-18.
const OPEN: Fill = {
  coin: "BTC",
  dir: "Open Long",
  px: "45760.0",
  sz: "0.00026",
  closedPnl: "0.0",
  fee: "0.007732",
  time: 1797612258566,
};
const CLOSE: Fill = {
  coin: "BTC",
  dir: "Close Long",
  px: "46102.0",
  sz: "0.00026",
  closedPnl: "0.08892",
  fee: "0.005393",
  time: 1797630953378,
};

describe("summarise", () => {
  it("reads a closed trade the way Hyperliquid recorded it", () => {
    const r = summarise([CLOSE, OPEN])!;
    expect(r.closed).toBe(true);
    expect(r.entry).toBe(45760);
    expect(r.exit).toBe(46102);
    expect(r.notionalUsd).toBeCloseTo(11.8976, 4);
    expect(r.grossUsd).toBeCloseTo(0.08892, 6);
    expect(r.feesUsd).toBeCloseTo(0.013125, 6);
    expect(r.netUsd).toBeCloseTo(0.075795, 6);
  });
  it("charges the opening fee to a trade that is still open", () => {
    const r = summarise([OPEN])!;
    expect(r.closed).toBe(false);
    expect(r.exit).toBeNull();
    expect(r.netUsd).toBeCloseTo(-0.007732, 6);
  });
  it("counts a partly closed trade as open", () => {
    const r = summarise([OPEN, { ...CLOSE, sz: "0.00010" }])!;
    expect(r.closed).toBe(false);
  });
  it("ignores other coins, earlier closes and a later trade", () => {
    const later = { ...OPEN, time: CLOSE.time + 5, px: "50000.0" };
    const stray = { ...CLOSE, time: OPEN.time - 5, closedPnl: "-9" };
    const mon = { ...OPEN, coin: "MON", fee: "5" };
    const r = summarise([stray, mon, OPEN, CLOSE, later])!;
    expect(r.entry).toBe(45760);
    expect(r.netUsd).toBeCloseTo(0.075795, 6);
  });
  it("is nothing without an opening fill", () => {
    expect(summarise([])).toBeNull();
    expect(summarise([CLOSE])).toBeNull();
  });
});

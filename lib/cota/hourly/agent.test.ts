import { describe, expect, it } from "vitest";
import {
  breakEvenPrice,
  ifSoldNow,
  ladder,
  parseCandles,
  replay,
  sellsAt,
  summarise,
  targetPrice,
  type AgentTrade,
  type Candle,
} from "./agent";

const H = 3_600_000;
const trade = (o: Partial<AgentTrade> = {}): AgentTrade => ({
  id: "a",
  at: 1,
  price: 100_000,
  size: 0.0002,
  target_price: 100_300,
  open_fee_usd: 0.013,
  released: false,
  sold: null,
  ...o,
});

describe("where a bought trade sells", () => {
  it("waits for the target, and the market has to be above it", () => {
    expect(targetPrice(100_000, 30)).toBeCloseTo(100_300, 6);
    expect(sellsAt(100_300)).toBeCloseTo(100_501.002, 2);
    expect(sellsAt(100_300) * (1 - 0.002)).toBeCloseTo(100_300, 6);
  });
  it("breaks even above the buy price by the round trip's fees", () => {
    expect(breakEvenPrice(100_000)).toBeCloseTo(100_110, 6);
  });
});

describe("ifSoldNow", () => {
  it("takes both fees off the move", () => {
    // +$100 on 0.0002 BTC is $0.02; the buy fee was $0.013; the sale costs 0.045%.
    expect(ifSoldNow(trade(), 100_100)).toBeCloseTo(
      0.02 - 0.013 - 100_100 * 0.0002 * 0.00045,
      9,
    );
  });
  it("is a loss at the buy price", () => {
    expect(ifSoldNow(trade(), 100_000)).toBeLessThan(0);
  });
  it("estimates the buy fee when the venue has not reported it", () => {
    expect(ifSoldNow(trade({ open_fee_usd: 0 }), 100_000)).toBeCloseTo(
      -(100_000 * 0.0002 * (0.00065 + 0.00045)),
      9,
    );
  });
});

describe("summarise", () => {
  it("adds up what finished trades kept and what fees cost", () => {
    const s = summarise([
      trade({
        id: "x",
        sold: { at: 2, price: 100_600, net_usd: 0.098 },
      }),
      trade({ id: "y" }),
    ]);
    expect(s.sold).toBe(1);
    expect(s.keptUsd).toBeCloseTo(0.098, 9);
    expect(s.open?.id).toBe("y");
    // gross 0.12 less net 0.098 on the sold one, plus the open one's buy fee
    expect(s.feesUsd).toBeCloseTo(0.022 + 0.013, 9);
  });
  it("leaves out a sale whose result the venue has not reported", () => {
    const s = summarise([
      trade({ sold: { at: 2, price: 100_600, net_usd: null } }),
    ]);
    expect(s).toMatchObject({ keptUsd: 0, sold: 1, open: null });
    expect(s.feesUsd).toBeCloseTo(0.013, 9);
  });
});

describe("ladder", () => {
  it("puts the highest price at the top and spaces by price", () => {
    const rows = ladder(
      [
        { key: "now", price: 90 },
        { key: "sell", price: 110 },
        { key: "buy", price: 100 },
      ],
      100,
      10,
    );
    expect(rows.map((r) => r.key)).toEqual(["sell", "buy", "now"]);
    expect(rows.map((r) => r.y)).toEqual([0, 50, 100]);
  });
  it("keeps close marks apart and inside the ladder", () => {
    const rows = ladder(
      [
        { key: "a", price: 100.3 },
        { key: "b", price: 100.2 },
        { key: "c", price: 100.1 },
        { key: "d", price: 50 },
      ],
      100,
      20,
    );
    for (let i = 1; i < rows.length; i++)
      expect(rows[i].y - rows[i - 1].y).toBeGreaterThanOrEqual(20 - 1e-9);
    expect(rows[0].y).toBeGreaterThanOrEqual(0);
    expect(rows[3].y).toBeLessThanOrEqual(100);
  });
  it("handles one mark and equal prices", () => {
    expect(ladder([{ key: "a", price: 5 }], 100)).toEqual([
      { key: "a", price: 5, y: 0 },
    ]);
    const same = ladder(
      [
        { key: "a", price: 5 },
        { key: "b", price: 5 },
      ],
      100,
      20,
    );
    expect(same[1].y - same[0].y).toBe(20);
  });
});

describe("parseCandles", () => {
  it("reads Hyperliquid's strings and drops what is not a candle", () => {
    expect(
      parseCandles([
        { t: 2 * H, o: "101", h: "102", l: "100", c: "101.5" },
        { t: H, o: "100", h: "101", l: "99", c: "101" },
        { t: 3 * H, o: "x", h: "1", l: "1", c: "1" },
        null,
      ]),
    ).toEqual([
      { t: H, o: 100, h: 101, l: 99, c: 101 },
      { t: 2 * H, o: 101, h: 102, l: 100, c: 101.5 },
    ]);
    expect(parseCandles({})).toEqual([]);
  });
});

describe("replay", () => {
  const rule = { targetBps: 30, notionalUsd: 20, maxTradesPerDay: 6 };
  const k = (hours: number, o: number, h: number, c: number): Candle => ({
    t: Math.round(hours * H),
    o,
    h,
    l: Math.min(o, c),
    c,
  });
  it("buys on the hour, sells at the sale price and buys again next hour", () => {
    const out = replay(
      [
        k(1, 100_000, 100_100, 100_050),
        k(1.5, 100_050, 100_700, 100_600), // above 100,501: sold
        k(2, 100_600, 100_650, 100_400), // bought again at 100,600
        k(2.5, 100_400, 100_450, 100_300),
      ],
      rule,
    );
    expect(out.sales).toBe(1);
    expect(out.keptUsd).toBeGreaterThan(0);
    expect(out.open?.entry).toBe(100_600);
    expect(out.open?.ifSoldNowUsd).toBeLessThan(0);
  });
  it("never sells below the sale price, however long it waits", () => {
    const out = replay(
      [k(1, 100_000, 100_400, 99_000), k(2, 99_000, 99_500, 98_000)],
      rule,
    );
    expect(out.sales).toBe(0);
    expect(out.open?.entry).toBe(100_000);
  });
  it("does not buy between hours or past the daily count", () => {
    expect(replay([k(1.5, 100_000, 101_000, 100_500)], rule).open).toBeNull();
    const day = [];
    for (let h = 0; h < 6; h++) day.push(k(24 + h, 100_000, 101_000, 100_900));
    const out = replay(day, { ...rule, maxTradesPerDay: 2 });
    expect(out.sales).toBe(2);
    expect(out.open).toBeNull();
  });
  it("has nothing to say about no prices", () => {
    expect(replay([], rule)).toEqual({
      sales: 0,
      keptUsd: 0,
      open: null,
      hours: 0,
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  closeNow,
  feesPaidOnOpen,
  fillPrice,
  parseAccount,
  parseBook,
  type OpenPosition,
} from "./risk";

const book = parseBook({
  coin: "BTC",
  levels: [
    [
      { px: "45000.0", sz: "0.0003", n: 1 },
      { px: "44990.0", sz: "1.0", n: 3 },
    ],
    [
      { px: "45002.0", sz: "0.5", n: 2 },
      { px: "bad", sz: "1" },
    ],
  ],
});

describe("parseBook and fillPrice", () => {
  it("reads both sides and drops unusable levels", () => {
    expect(book.bids).toHaveLength(2);
    expect(book.asks).toEqual([{ px: 45002, sz: 0.5 }]);
    expect(parseBook(null)).toEqual({ bids: [], asks: [] });
  });
  it("walks the levels for the average price", () => {
    expect(fillPrice(book.bids, 0.0003)).toBe(45000);
    // 0.0003 at 45000 and 0.0001 at 44990.
    expect(fillPrice(book.bids, 0.0004)).toBeCloseTo(44997.5, 6);
  });
  it("gives no price when the book cannot fill the size", () => {
    expect(fillPrice(book.asks, 0.6)).toBeNull();
    expect(fillPrice([], 1)).toBeNull();
    expect(fillPrice(book.bids, 0)).toBeNull();
    expect(fillPrice(book.bids, Number.NaN)).toBeNull();
  });
});

// The account state shape Hyperliquid returned on 2026-12-21, with a position.
const state = {
  marginSummary: { accountValue: "19.832928" },
  withdrawable: "9.949648",
  assetPositions: [
    {
      type: "oneWay",
      position: {
        coin: "BTC",
        szi: "0.00044",
        entryPx: "44940.0",
        positionValue: "19.76656",
        unrealizedPnl: "-0.00704",
        liquidationPx: "22701.5",
        leverage: { type: "cross", value: 2 },
      },
    },
  ],
};

describe("parseAccount", () => {
  it("reads the account and its open position", () => {
    const a = parseAccount(state);
    expect(a.valueUsd).toBe(19.832928);
    expect(a.freeUsd).toBe(9.949648);
    expect(a.positions).toEqual([
      {
        coin: "BTC",
        side: "long",
        size: 0.00044,
        entry: 44940,
        leverage: 2,
        notionalUsd: 19.76656,
        markPnlUsd: -0.00704,
        liquidation: 22701.5,
      },
    ]);
  });
  it("reads a short, and a missing liquidation price as unknown", () => {
    const a = parseAccount({
      ...state,
      assetPositions: [
        {
          position: {
            ...state.assetPositions[0].position,
            szi: "-0.001",
            liquidationPx: null,
          },
        },
      ],
    });
    expect(a.positions[0].side).toBe("short");
    expect(a.positions[0].size).toBe(0.001);
    expect(a.positions[0].liquidation).toBeNull();
  });
  it("reads a flat account, and refuses anything that is not an account", () => {
    expect(parseAccount({ ...state, assetPositions: [] }).positions).toEqual(
      [],
    );
    for (const bad of [null, {}, { marginSummary: {}, withdrawable: "1" }])
      expect(() => parseAccount(bad)).toThrow();
  });
});

const fills = [
  { coin: "BTC", time: 1, dir: "Open Long", fee: "0.01", startPosition: "0.0" },
  {
    coin: "BTC",
    time: 2,
    dir: "Close Long",
    fee: "0.008",
    startPosition: "0.00044",
  },
  {
    coin: "BTC",
    time: 3,
    dir: "Open Long",
    fee: "0.012852",
    startPosition: "0.0",
  },
  {
    coin: "BTC",
    time: 4,
    dir: "Open Long",
    fee: "0.002",
    startPosition: "0.00044",
  },
  { coin: "MON", time: 5, dir: "Open Long", fee: "9", startPosition: "0.0" },
];

describe("feesPaidOnOpen", () => {
  it("adds only the fills since the account was last flat in that coin", () => {
    expect(feesPaidOnOpen(fills, "BTC")).toBeCloseTo(0.014852, 9);
  });
  it("is unknown when the fills do not reach back to a flat account", () => {
    expect(feesPaidOnOpen(fills.slice(3, 4), "BTC")).toBeNull();
    expect(feesPaidOnOpen([], "BTC")).toBeNull();
    expect(feesPaidOnOpen(null, "BTC")).toBeNull();
  });
});

describe("closeNow", () => {
  const p: OpenPosition = parseAccount(state).positions[0];
  it("nets the exit against the book, the fee to leave and the fees paid", () => {
    const c = closeNow(p, book, 0.012852);
    // 0.0003 at 45000 and 0.00014 at 44990: average 44996.818...
    expect(c?.exit).toBeCloseTo(44996.8182, 3);
    const gross = (44996.8182 - 44940) * 0.00044;
    const fee = 44996.8182 * 0.00044 * 0.00045;
    expect(c?.netUsd).toBeCloseTo(gross - fee - 0.012852, 6);
    expect(c?.netBps).toBeCloseTo((c!.netUsd / (44940 * 0.00044)) * 10_000, 6);
  });
  it("a short buys back at the asks", () => {
    const c = closeNow({ ...p, side: "short" }, book, 0);
    expect(c?.exit).toBe(45002);
    expect(c!.netUsd).toBeLessThan(0);
  });
  it("is unknown without fees paid or without a book deep enough", () => {
    expect(closeNow(p, book, null)).toBeNull();
    expect(closeNow({ ...p, size: 5 }, book, 0)).toBeNull();
  });
});

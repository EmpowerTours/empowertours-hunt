import { describe, expect, it } from "vitest";
import {
  BadRequest,
  classify,
  LIMIT,
  mandateUrl,
  MINE,
  minePath,
  shapeBody,
} from "./mandate";

const ME = "0xf2b34F91F67C267f750A2780e71e3733CBe5587A";
const D = "ab".repeat(32);

describe("classify", () => {
  it("marks everything that can open a trade", () => {
    for (const p of [
      "typed-data",
      "sign",
      "hl/agent/payload",
      "hl/agent/complete",
      "hl/fee/payload",
      "hl/fee/complete",
      "hl/order/payload",
      "hl/order/complete",
    ])
      expect(classify("POST", p)).toEqual({ method: "POST", opens: true });
  });
  it("leaves the ways out open", () => {
    for (const p of [
      "hl/close/payload",
      "hl/close/complete",
      "hl/stop/payload",
      "hl/stop/complete",
      // Taking over a leftover trade only ever lets it be sold.
      "hl/take/payload",
      "hl/take/complete",
    ])
      expect(classify("POST", p)).toEqual({ method: "POST", opens: false });
    expect(classify("GET", `hl/status/${D}`)).toEqual({
      method: "GET",
      opens: false,
    });
    expect(classify("GET", `hl/status/0x${D}`)).toEqual({
      method: "GET",
      opens: false,
    });
    expect(classify("GET", `hl/account/${ME}`)).toEqual({
      method: "GET",
      opens: false,
    });
  });
  it("forwards nothing else", () => {
    for (const [m, p] of [
      ["POST", "anchor/tx"],
      ["POST", "hl/status/" + D],
      ["GET", "typed-data"],
      ["GET", "hl/status/nope"],
      ["GET", "hl/account/0x12"],
      ["GET", "hl/check/" + D],
      ["GET", `hl/status/${D}/x`],
      ["GET", "../health"],
      ["DELETE", "sign"],
      ["POST", "hl/order"],
      ["POST", ""],
    ] as const)
      expect(classify(m, p)).toBeNull();
  });
});

describe("shapeBody", () => {
  it("sets every term of a new limit but the daily loss and the length, for the caller's own wallet", () => {
    const out = shapeBody(
      "typed-data",
      {
        account: "0x0000000000000000000000000000000000000001",
        market: "MON",
        max_notional_usd: 1e9,
        max_leverage: 40,
        max_builder_fee_bps: 0,
        max_total_trades: 1e6,
        days: 30,
        max_daily_loss_usd: 10,
      },
      ME,
    );
    expect(out).toEqual({
      account: ME,
      market: "BTC",
      max_notional_usd: 100,
      max_leverage: 3,
      max_trades_per_day: 6,
      max_total_trades: 180,
      max_builder_fee_bps: 2,
      max_daily_loss_usd: 10,
      days: 30,
    });
  });
  it("passes on each length on offer, with six trades for each of its days", () => {
    expect(LIMIT.daysChoices).toEqual([3, 7, 14, 30]);
    for (const days of LIMIT.daysChoices)
      expect(
        shapeBody("typed-data", { max_daily_loss_usd: 5, days }, ME),
      ).toMatchObject({ days, max_total_trades: 6 * days });
  });
  it("means 7 days when no length is named, as before there was a choice", () => {
    expect(
      shapeBody("typed-data", { max_daily_loss_usd: 5 }, ME),
    ).toMatchObject({ days: 7, max_total_trades: 42 });
  });
  it("refuses a length that is not on the list", () => {
    for (const days of [0, 1, 5, 7.5, 31, 60, 180, 365, -7, "7", null, NaN])
      expect(() =>
        shapeBody("typed-data", { max_daily_loss_usd: 5, days }, ME),
      ).toThrow(BadRequest);
  });
  it("refuses a daily loss that is not on the list", () => {
    for (const loss of [0, -5, 7, 1000, "abc", undefined])
      expect(() =>
        shapeBody("typed-data", { max_daily_loss_usd: loss }, ME),
      ).toThrow(BadRequest);
  });
  const mandate = {
    account: ME.toLowerCase(),
    markets: ["BTC"],
    max_builder_fee_bps: 2,
    max_notional_usd: 100,
    max_leverage: 3,
    max_total_trades: 42,
    not_before: 1_798_500_000,
    not_after: 1_798_500_000 + 7 * 86_400,
  };
  it("stores only a limit for this wallet on this product's terms", () => {
    expect(
      shapeBody("sign", { mandate, signature: "0xsig", extra: 1 }, ME),
    ).toEqual({ mandate, signature: "0xsig" });
    for (const bad of [
      { account: "0x0000000000000000000000000000000000000001" },
      { markets: ["MON"] },
      { markets: ["BTC", "MON"] },
      { max_builder_fee_bps: 0 },
      { max_notional_usd: 101 },
      { max_leverage: 4 },
      // The length is read off the signed times.
      { not_after: 1_798_500_000 + 60 * 86_400 },
      { not_after: 1_798_500_000 + 7 * 86_400 + 1 },
      { not_after: undefined },
      { max_total_trades: 43 },
      { max_total_trades: undefined },
    ])
      expect(() =>
        shapeBody(
          "sign",
          { mandate: { ...mandate, ...bad }, signature: "0x" },
          ME,
        ),
      ).toThrow(BadRequest);
    expect(() => shapeBody("sign", { signature: "0x" }, ME)).toThrow(
      BadRequest,
    );
  });
  it("stores a limit of each length on offer", () => {
    for (const days of LIMIT.daysChoices) {
      const m = {
        ...mandate,
        not_after: mandate.not_before + days * 86_400,
        max_total_trades: 6 * days,
      };
      expect(shapeBody("sign", { mandate: m, signature: "0xsig" }, ME)).toEqual(
        { mandate: m, signature: "0xsig" },
      );
    }
  });
  it("fixes every term of the automatic rule but the profit target", () => {
    expect(
      shapeBody(
        "hl/auto/payload",
        {
          digest: D,
          target_bps: 30,
          not_after: 1_800_000_000,
          notional_usd: 5000,
          leverage: 40,
          max_trades_per_day: 99,
        },
        ME,
      ),
    ).toEqual({
      digest: D,
      notional_usd: 20,
      leverage: 2,
      target_bps: 30,
      max_trades_per_day: 6,
      not_after: 1_800_000_000,
    });
    for (const bad of [5, 31, "30", null])
      expect(() =>
        shapeBody(
          "hl/auto/payload",
          { digest: D, target_bps: bad, not_after: 1_800_000_000 },
          ME,
        ),
      ).toThrow(BadRequest);
    for (const bad of [0, 1.5, "1800000000", undefined])
      expect(() =>
        shapeBody(
          "hl/auto/payload",
          { digest: D, target_bps: 30, not_after: bad },
          ME,
        ),
      ).toThrow(BadRequest);
  });
  it("turning the rule off releases the trade only when asked to", () => {
    expect(
      shapeBody("hl/auto/stop/payload", { digest: D, release: "yes" }, ME),
    ).toEqual({ digest: D, release: false });
    expect(
      shapeBody("hl/auto/stop/payload", { digest: D, release: true }, ME),
    ).toEqual({ digest: D, release: true });
  });
  it("starting the rule is gated like a trade; reading and stopping it are not", () => {
    expect(classify("POST", "hl/auto/payload")).toEqual({
      method: "POST",
      opens: true,
    });
    expect(classify("POST", "hl/auto/complete")?.opens).toBe(true);
    expect(classify("POST", "hl/auto/stop/payload")?.opens).toBe(false);
    expect(classify("POST", "hl/auto/stop/complete")?.opens).toBe(false);
    expect(classify("GET", `hl/auto/${D}`)?.opens).toBe(false);
    expect(classify("GET", "hl/auto/nope")).toBeNull();
    // A caller cannot name a wallet: only its own, filled in by the route.
    expect(classify("GET", MINE)?.opens).toBe(false);
    expect(classify("GET", `hl/latest/${ME}`)).toBeNull();
    expect(minePath(ME)).toBe(`hl/latest/${ME}`);
  });
  it("passes an order's own fields and nothing else", () => {
    expect(
      shapeBody(
        "hl/order/payload",
        {
          digest: D,
          side: "long",
          notional_usd: 20,
          leverage: 2,
          close_at: 5,
          hold: "yes",
          market: "MON",
        },
        ME,
      ),
    ).toEqual({
      digest: D,
      side: "long",
      notional_usd: 20,
      leverage: 2,
      close_at: 5,
      hold: false,
    });
  });
  it("passes a held trade's target price, and only a real one", () => {
    const order = {
      digest: D,
      side: "long",
      notional_usd: 20,
      leverage: 2,
      close_at: 5,
      hold: true,
    };
    expect(
      shapeBody("hl/order/payload", { ...order, target_price: 47100 }, ME),
    ).toMatchObject({ hold: true, target_price: 47100 });
    for (const bad of [0, -1, "47100", NaN, Infinity, null])
      expect(
        shapeBody("hl/order/payload", { ...order, target_price: bad }, ME),
      ).not.toHaveProperty("target_price");
    expect(
      shapeBody(
        "hl/order/payload",
        { ...order, hold: false, target_price: 47100 },
        ME,
      ),
    ).not.toHaveProperty("target_price");
  });
  it("names only the limit and the trade when one is taken over", () => {
    expect(
      shapeBody(
        "hl/take/payload",
        { digest: D, order: "o1", size: 9, target_price: 1 },
        ME,
      ),
    ).toEqual({ digest: D, order: "o1" });
  });
  it("refuses a body that is not an object", () => {
    for (const bad of [null, [], "x", 3])
      expect(() => shapeBody("sign", bad, ME)).toThrow(BadRequest);
  });
});

describe("mandateUrl", () => {
  it("needs a real http address and drops a trailing slash", () => {
    expect(mandateUrl("https://m.example/")).toBe("https://m.example");
    for (const bad of [undefined, "", "  ", "m.example", "ftp://m"])
      expect(mandateUrl(bad)).toBeNull();
    expect(LIMIT.market).toBe("BTC");
  });
});

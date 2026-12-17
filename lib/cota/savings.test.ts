import { describe, expect, it } from "vitest";
import type { RouteQuotes } from "./ausd-route";
import {
  ORDER_HEADROOM_BPS,
  planOneClick,
  type Balances,
  type Conditions,
} from "./oneclick";
import { planWithRouteQuote } from "./route-plan";
import {
  DEFAULT_SAVINGS_PCT,
  MAX_SAVINGS_PCT,
  clampSavingsPct,
  grossForDeposit,
  reviveSavingsPct,
  savingsBpsFromPct,
  savingsKey,
  splitAusd,
} from "./savings";

const WEI = 10n ** 18n;
const TEN = 10_000_000n;

const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.0074,
  minDeposit6: TEN,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};
const bal = (over: Partial<Balances> = {}): Balances => ({
  walletMonWei: 3_000n * WEI,
  walletAusd6: 0n,
  perplAusd6: 0n,
  ...over,
});
const pool =
  (spot = 0.0072) =>
  async (monWei: bigint): Promise<RouteQuotes> => ({
    v4: BigInt(Math.floor((Number(monWei) / 1e18) * spot * 1e6)),
    desk: null,
    deskAvailable: null,
  });

describe("savings setting", () => {
  it("defaults to 10% and is capped at 50%", () => {
    expect(DEFAULT_SAVINGS_PCT).toBe(10);
    expect(MAX_SAVINGS_PCT).toBe(50);
    expect(reviveSavingsPct(undefined)).toBe(10);
    expect(reviveSavingsPct(0)).toBe(0);
    expect(reviveSavingsPct(25)).toBe(25);
    expect(reviveSavingsPct(80)).toBe(50);
    expect(reviveSavingsPct(-5)).toBe(0);
    expect(reviveSavingsPct(12.6)).toBe(13);
    expect(reviveSavingsPct("abc")).toBe(10);
    expect(reviveSavingsPct(NaN)).toBe(10);
    expect(clampSavingsPct(null)).toBe(10);
  });

  it("is stored per wallet, case-insensitively", () => {
    expect(savingsKey("0xAbC")).toBe(savingsKey("0xabc"));
    expect(savingsKey("0xabc")).not.toBe(savingsKey("0xdef"));
    expect(savingsKey(null)).toBe(savingsKey(undefined));
  });

  it("converts to basis points", () => {
    expect(savingsBpsFromPct(10)).toBe(1_000n);
    expect(savingsBpsFromPct(0)).toBe(0n);
    expect(savingsBpsFromPct(50)).toBe(5_000n);
  });
});

describe("splitAusd and grossForDeposit", () => {
  it("splits 10% off, savings rounded down, nothing lost", () => {
    const { savings6, deposit6 } = splitAusd(12_345_679n, 1_000n);
    expect(savings6).toBe(1_234_567n);
    expect(savings6 + deposit6).toBe(12_345_679n);
  });
  it("0% keeps everything for Perpl", () => {
    expect(splitAusd(5_000_000n, 0n)).toEqual({
      savings6: 0n,
      deposit6: 5_000_000n,
    });
  });
  it("refuses 100% and negatives", () => {
    expect(() => splitAusd(1n, 10_000n)).toThrow(RangeError);
    expect(() => splitAusd(1n, -1n)).toThrow(RangeError);
    expect(() => grossForDeposit(1n, 10_000n)).toThrow(RangeError);
  });
  it("the gross always leaves at least the deposit after the cut", () => {
    for (const bps of [0n, 500n, 1_000n, 2_500n, 5_000n]) {
      for (const d of [1n, 3_000_000n, TEN, 12_078_927n, 999_999_999n]) {
        const g = grossForDeposit(d, bps);
        expect(splitAusd(g, bps).deposit6).toBeGreaterThanOrEqual(d);
        // ... and is never more than a unit above the exact figure.
        expect(g * (10_000n - bps)).toBeLessThan(d * 10_000n + 10_000n);
      }
    }
  });
});

describe("planOneClick with savings", () => {
  it("default 10%: buys enough that the Perpl part is still the $10 minimum", () => {
    const r = planOneClick(bal(), { ...cond, savingsBps: 1_000n });
    if (!r.ok) throw new Error("ok");
    expect(r.depositAusd6).toBe(TEN);
    expect(r.buyAusd6).toBe(grossForDeposit(TEN, 1_000n)); // 11.111112
    expect(splitAusd(r.buyAusd6, 1_000n).deposit6).toBeGreaterThanOrEqual(TEN);
    expect(r.savingsBps).toBe(1_000n);
  });

  it("0% is the plain plan: the swap buys exactly the deposit", () => {
    const r = planOneClick(bal(), { ...cond, savingsBps: 0n });
    const none = planOneClick(bal(), cond);
    expect(r).toEqual(none);
    if (r.ok) expect(r.buyAusd6).toBe(TEN);
  });

  it("a larger setting sells more MON for the same deposit", () => {
    const a = planOneClick(bal(), { ...cond, savingsBps: 0n });
    const b = planOneClick(bal(), { ...cond, savingsBps: 1_000n });
    const c = planOneClick(bal(), { ...cond, savingsBps: 2_500n });
    if (!a.ok || !b.ok || !c.ok) throw new Error("ok");
    expect(b.swapMonWei).toBeGreaterThan(a.swapMonWei);
    expect(c.swapMonWei).toBeGreaterThan(b.swapMonWei);
    // The Perpl part, and so the order, does not change with savings.
    expect(c.depositAusd6).toBe(a.depositAusd6);
    expect(c.orderNotional6).toBe(a.orderNotional6);
  });

  it("a chosen share: the savings come out of what the share buys", () => {
    const r = planOneClick(bal(), {
      ...cond,
      targetMonWei: 3_000n * WEI,
      savingsBps: 1_000n,
    });
    const plain = planOneClick(bal(), { ...cond, targetMonWei: 3_000n * WEI });
    if (!r.ok || !plain.ok) throw new Error("ok");
    expect(r.depositAusd6).toBeLessThan(plain.depositAusd6);
    // Both sell about the same MON; 10% of the AUSD is held back.
    expect(Number(r.depositAusd6) / Number(plain.depositAusd6)).toBeCloseTo(
      0.9,
      2,
    );
    expect(Number(r.swapMonWei) / Number(plain.swapMonWei)).toBeCloseTo(1, 2);
  });

  it("existing wallet AUSD is not used: same plan with or without it", () => {
    const a = planOneClick(bal(), { ...cond, savingsBps: 1_000n });
    const b = planOneClick(bal({ walletAusd6: 500_000_000n }), {
      ...cond,
      savingsBps: 1_000n,
    });
    expect(b).toEqual(a);
  });

  it("is short, with the savings cut priced in, when MON cannot cover it", () => {
    const r = planOneClick(bal({ walletMonWei: 1_000n * WEI }), {
      ...cond,
      savingsBps: 1_000n,
    });
    if (r.ok) throw new Error("expected short");
    expect(r.reason).toBe("short");
    const plain = planOneClick(bal({ walletMonWei: 1_000n * WEI }), cond);
    if (plain.ok) throw new Error("expected short");
    expect(r.needMonWei).toBeGreaterThan(plain.needMonWei);
  });

  it("rejects a savings share of 100% or more", () => {
    expect(() => planOneClick(bal(), { ...cond, savingsBps: 10_000n })).toThrow(
      RangeError,
    );
  });

  it("an existing account with 3+ AUSD and no chosen share swaps nothing, so saves nothing", () => {
    const r = planOneClick(bal({ perplAusd6: 12_000_000n }), {
      ...cond,
      savingsBps: 1_000n,
    });
    if (!r.ok) throw new Error("ok");
    expect(r.swapMonWei).toBe(0n);
    expect(r.buyAusd6).toBe(0n);
    expect(r.steps).not.toContain("swap");
  });
});

describe("planWithRouteQuote with savings", () => {
  it.each([0n, 1_000n, 2_500n, 5_000n])(
    "at %s bps the Perpl part clears $10 AND the $3 order fill even at the swap's minimum",
    async (bps) => {
      const r = await planWithRouteQuote(
        bal(),
        { ...cond, savingsBps: bps },
        pool(),
      );
      if (!r.plan.ok || !r.swap) throw new Error("expected a swap");
      expect(r.swap.minPerplAusd6).toBeGreaterThanOrEqual(TEN);
      expect(r.swap.perplAusd6).toBeGreaterThanOrEqual(r.swap.minPerplAusd6);
      expect(r.swap.savingsAusd6 + r.swap.perplAusd6).toBe(
        r.swap.expectedAusd6,
      );
      expect(r.swap.minAusd6).toBeLessThanOrEqual(r.swap.expectedAusd6);
      // The order that Perpl part backs fits the venue's fill minimum.
      expect(r.plan.orderNotional6).toBeGreaterThanOrEqual(3_000_000n);
      expect(r.plan.orderNotional6).toBe(
        (r.plan.tradeAusd6 * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
      );
    },
  );

  it("default 10% example: about 1 AUSD to savings, about 10 to Perpl", async () => {
    const r = await planWithRouteQuote(
      bal(),
      { ...cond, savingsBps: 1_000n },
      pool(),
    );
    if (!r.swap) throw new Error("swap");
    expect(Number(r.swap.savingsAusd6) / 1e6).toBeGreaterThan(1.0);
    expect(Number(r.swap.savingsAusd6) / 1e6).toBeLessThan(1.3);
    expect(Number(r.swap.perplAusd6) / 1e6).toBeGreaterThan(10);
    expect(Number(r.swap.perplAusd6) / 1e6).toBeLessThan(10.5);
  });

  it("fails safe with no quote even when savings are set", async () => {
    const none = async (): Promise<RouteQuotes> => ({
      v4: null,
      desk: null,
      deskAvailable: null,
    });
    const r = await planWithRouteQuote(
      bal(),
      { ...cond, savingsBps: 1_000n },
      none,
    );
    if (r.plan.ok) throw new Error("must be blocked");
    expect(r.plan.reason).toBe("no_route_quote");
  });
});

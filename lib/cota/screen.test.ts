import { describe, expect, it } from "vitest";
import type { Blocked, OneClick, Plan } from "./oneclick";
import { planOneClick, type Balances, type Conditions } from "./oneclick";
import { planWithRouteQuote } from "./route-plan";
import { savingsControlVisible } from "./screen";

const blocked = (reason: Blocked["reason"]): Blocked => ({
  ok: false,
  reason,
  shortfallMonWei: 0n,
  haveMonWei: 0n,
  needMonWei: 0n,
});
const okPlan = { ok: true } as Plan;

describe("savingsControlVisible", () => {
  it("is on the normal screen", () => {
    expect(savingsControlVisible(okPlan, false)).toBe(true);
  });
  it("is on the not-enough screen, so savings can be lowered there", () => {
    expect(savingsControlVisible(blocked("short"), false)).toBe(true);
  });
  it("is off while finishing an already-swapped deposit", () => {
    expect(savingsControlVisible(okPlan, true)).toBe(false);
    expect(savingsControlVisible(blocked("short"), true)).toBe(false);
  });
  it("is off on screens about something else", () => {
    expect(savingsControlVisible(blocked("not_enrolled"), false)).toBe(false);
    expect(savingsControlVisible(blocked("no_route_quote"), false)).toBe(false);
    expect(savingsControlVisible(blocked("below_min_order"), false)).toBe(
      false,
    );
  });
});

describe("lowering savings gets a short wallet through (what the slider is for)", () => {
  const WEI = 10n ** 18n;
  const cond: Conditions = {
    enrolled: true,
    hasLeash: true,
    monUsd: 0.0074,
    minDeposit6: 10_000_000n,
    minTrade6: 3_000_000n,
    gasReserveWei: WEI / 10n,
    slippageBps: 150n,
    targetMonWei: null,
    leashMaxNotional6: null,
    oneClickNotional6: 50_000_000n,
    minFillable6: 3_000_000n,
  };
  const pool = async (m: bigint) => ({
    v4: BigInt(Math.floor((Number(m) / 1e18) * 0.0072 * 1e6)),
    desk: null,
    deskAvailable: null,
  });
  // Enough MON for the deposit at 0% but not at 50% savings.
  const b: Balances = {
    walletMonWei: 1_700n * WEI,
    walletAusd6: 0n,
    perplAusd6: 0n,
  };

  it("short at 50%, fine at 0%", async () => {
    const high = await planWithRouteQuote(
      b,
      { ...cond, savingsBps: 5_000n },
      pool,
    );
    expect(high.plan.ok).toBe(false);
    if (!high.plan.ok) expect(high.plan.reason).toBe("short");
    expect(savingsControlVisible(high.plan as OneClick, false)).toBe(true);
    const low = await planWithRouteQuote(b, { ...cond, savingsBps: 0n }, pool);
    expect(low.plan.ok).toBe(true);
    // The need shown on the short screen falls as savings falls.
    const need = (bps: bigint) => {
      const r = planOneClick(b, { ...cond, savingsBps: bps });
      return r.ok ? 0n : r.needMonWei;
    };
    expect(need(5_000n)).toBeGreaterThan(need(2_500n));
  });
});

// ---------------------------------------------------------------------------
// Finishing a deposit whose swap already landed.
//
// The plan is: deposit the recorded Perpl share (pending-deposit.ts), then the
// leash if there is none, then trade. No swap step and no savings cut: the swap
// has happened and the cut was taken from it. The wallet's other AUSD is not in
// the plan at all.
//
// Pure. Built on planOneClick so the order is sized, clamped and checked against
// the venue's fill minimum by the same code as a normal press.
// ---------------------------------------------------------------------------

import {
  planOneClick,
  type Balances,
  type Conditions,
  type OneClick,
  type Step,
} from "./oneclick";

export function planDepositRecovery(
  b: Balances,
  c: Conditions,
  pending6: bigint,
): OneClick {
  // The collateral will be what is at the venue plus what is about to arrive.
  const inner = planOneClick(
    { ...b, perplAusd6: b.perplAusd6 + pending6 },
    { ...c, targetMonWei: null, savingsBps: 0n },
  );
  if (!inner.ok) return inner;

  // The record is too small to trade on by itself: the planner wants a swap.
  // There is none to run here, and selling more MON is not what was asked for.
  if (inner.steps.includes("swap") || inner.steps.includes("deposit")) {
    return {
      ok: false,
      reason: "below_min_order",
      shortfallMonWei: 0n,
      haveMonWei: b.walletMonWei,
      needMonWei: 0n,
    };
  }

  // The deposit is a transaction: it needs gas, whatever the steps after it do.
  if (b.walletMonWei < c.gasReserveWei) {
    return {
      ok: false,
      reason: "short",
      shortfallMonWei: c.gasReserveWei - b.walletMonWei,
      haveMonWei: b.walletMonWei,
      needMonWei: c.gasReserveWei,
    };
  }

  const steps: Step[] = [
    "deposit",
    ...inner.steps.filter((s) => s !== "swap" && s !== "deposit"),
  ];
  return {
    ...inner,
    steps,
    swapMonWei: 0n,
    buyAusd6: 0n,
    savingsBps: 0n,
    depositAusd6: pending6,
  };
}

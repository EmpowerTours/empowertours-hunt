import { describe, expect, it } from "vitest";
import {
  ORDER_HEADROOM_BPS,
  orderNotionalAfterDeposit,
  type Balances,
  type Conditions,
} from "./oneclick";
import { planDepositRecovery } from "./recovery";

const WEI = 10n ** 18n;
const PENDING = 10_147_642n;
const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.0073,
  minDeposit6: 10_000_000n,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};
const bal = (over: Partial<Balances> = {}): Balances => ({
  walletMonWei: 2_000n * WEI,
  walletAusd6: 511_000_000n,
  perplAusd6: 0n,
  ...over,
});

describe("planDepositRecovery", () => {
  it("deposits the recorded share, swaps nothing, then trades", () => {
    const r = planDepositRecovery(bal(), cond, PENDING);
    if (!r.ok) throw new Error("ok");
    expect(r.steps).toEqual(["deposit", "trade"]);
    expect(r.swapMonWei).toBe(0n);
    expect(r.buyAusd6).toBe(0n);
    expect(r.depositAusd6).toBe(PENDING);
    expect(r.tradeAusd6).toBe(PENDING);
    expect(r.orderNotional6).toBe(
      (PENDING * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
    );
  });

  it("signs the leash between them when there is none", () => {
    const r = planDepositRecovery(bal(), { ...cond, hasLeash: false }, PENDING);
    if (!r.ok) throw new Error("ok");
    expect(r.steps).toEqual(["deposit", "leash", "trade"]);
  });

  it("never plans a swap, whatever share or amount the screen is on", () => {
    const r = planDepositRecovery(
      bal(),
      { ...cond, targetMonWei: 1_500n * WEI, savingsBps: 5_000n },
      PENDING,
    );
    if (!r.ok) throw new Error("ok");
    expect(r.steps).not.toContain("swap");
    expect(r.swapMonWei).toBe(0n);
    expect(r.savingsBps).toBe(0n);
  });

  it("ignores the wallet's other AUSD: the same plan with 0 or 500", () => {
    const a = planDepositRecovery(bal({ walletAusd6: 0n }), cond, PENDING);
    const b = planDepositRecovery(
      bal({ walletAusd6: 900_000_000n }),
      cond,
      PENDING,
    );
    expect(b).toEqual(a);
  });

  it("counts collateral already at Perpl, and shrinks the order on a short landing", () => {
    const r = planDepositRecovery(
      bal({ perplAusd6: 4_000_000n }),
      cond,
      PENDING,
    );
    if (!r.ok) throw new Error("ok");
    expect(r.tradeAusd6).toBe(4_000_000n + PENDING);
    const short = orderNotionalAfterDeposit(r, PENDING - 1_000_000n);
    expect(short).toBeLessThan(r.orderNotional6);
  });

  it("needs gas for the deposit itself", () => {
    const r = planDepositRecovery(
      bal({ walletMonWei: WEI / 20n }),
      cond,
      PENDING,
    );
    if (r.ok) throw new Error("expected short");
    expect(r.reason).toBe("short");
    expect(r.shortfallMonWei).toBe(WEI / 10n - WEI / 20n);
  });

  it("will not sell MON to top up a record too small to trade on", () => {
    const r = planDepositRecovery(bal(), cond, 1_000_000n);
    if (r.ok) throw new Error("expected blocked");
    expect(r.reason).toBe("below_min_order");
  });

  it("is blocked when not enrolled", () => {
    const r = planDepositRecovery(bal(), { ...cond, enrolled: false }, PENDING);
    if (r.ok) throw new Error("expected blocked");
    expect(r.reason).toBe("not_enrolled");
  });
});

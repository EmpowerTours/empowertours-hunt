import { describe, expect, it, vi } from "vitest";
import { addCapUsd, addLossReserve6 } from "./add-loss";
import {
  ORDER_HEADROOM_BPS,
  orderNotionalAfterDeposit,
  planOneClick,
  type Balances,
  type Conditions,
} from "./oneclick";
import { planDepositRecovery } from "./recovery";
import { planWithRouteQuote } from "./route-plan";
import { planKeyFor } from "./savings";
import { addLoss6For, type PositionView } from "./venue/position-view";

// 2026-12-08, account 5273 (read on chain): MON long 1,680 at $0.019329, mark
// $0.007864, $20.228621 free, nothing locked. The screen offered "Invest
// $19.72"; the trade route refused it: free $20.23 does not cover the $19.24
// loss an add must collateralize.
const WEI = 10n ** 18n;
const FREE = 20_228_621n;
const long: PositionView = {
  pid: 1,
  market: "MON",
  side: "long",
  size: 1680,
  scaled: true,
  leverageX: 1,
  entryUsd: 0.019329,
};
const LOSS = addLoss6For([long], "MON", "long", {
  markUsd: 0.007864,
  askUsd: 0.007907,
})!;

const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.007907,
  minDeposit6: 10_000_000n,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
  addLoss6: LOSS,
};
const bal = (over: Partial<Balances> = {}): Balances => ({
  walletMonWei: 3_691n * WEI,
  walletAusd6: 0n,
  perplAusd6: FREE,
  ...over,
});

describe("addLoss6For", () => {
  it("prices the unrealized loss of the long being added to", () => {
    // (0.019329 - 0.007864) * 1680 = 19.2612
    expect(Number(LOSS) / 1e6).toBeCloseTo(19.2612, 3);
  });
  it("uses whichever of mark and ask hurts the position more", () => {
    const lo = addLoss6For([long], "MON", "long", {
      markUsd: 0.008,
      askUsd: 0.007,
    })!;
    expect(Number(lo) / 1e6).toBeCloseTo((0.019329 - 0.007) * 1680, 3);
  });
  it("is zero for a position in profit, another market, or the other side", () => {
    expect(
      addLoss6For([long], "MON", "long", { markUsd: 0.03, askUsd: 0.03 }),
    ).toBe(0n);
    expect(
      addLoss6For([long], "BTC", "long", { markUsd: 0.001, askUsd: 0.001 }),
    ).toBe(0n);
    expect(
      addLoss6For([long], "MON", "short", { markUsd: 0.001, askUsd: 0.001 }),
    ).toBe(0n);
  });
  it("is null when the position cannot be priced", () => {
    expect(
      addLoss6For([{ ...long, entryUsd: null }], "MON", "long", {
        markUsd: 0.008,
        askUsd: 0.008,
      }),
    ).toBeNull();
    expect(
      addLoss6For([long], "MON", "long", { markUsd: null, askUsd: 0 }),
    ).toBeNull();
  });
});

describe("planOneClick with an open losing position", () => {
  it("blocks the exact 2026-12-08 case before any step, with numbers", () => {
    const p = planOneClick(bal(), cond);
    expect(p.ok).toBe(false);
    if (p.ok || p.reason !== "add_loss" || !p.addLoss)
      throw new Error("add_loss");
    expect(p.addLoss.free6).toBe(FREE);
    expect(p.addLoss.loss6).toBe(LOSS);
    expect(p.addLoss.maxAdd6).toBe(0n);
    // More collateral than now, and enough for the smallest fillable order.
    expect(p.addLoss.needFree6).toBeGreaterThan(FREE);
  });

  it("is what the old planner got wrong: without the loss it offers $19.72", () => {
    const p = planOneClick(bal(), { ...cond, addLoss6: 0n });
    if (!p.ok) throw new Error("ok");
    expect(p.orderNotional6).toBe(19_722_905n);
  });

  it("offers a button once the collateral covers loss plus the minimum", () => {
    const need = (() => {
      const p = planOneClick(bal(), cond);
      if (p.ok || !p.addLoss) throw new Error("blocked");
      return p.addLoss.needFree6;
    })();
    const at = planOneClick(bal({ perplAusd6: need }), cond);
    if (!at.ok) throw new Error("ok at needFree6");
    expect(at.orderNotional6).toBeGreaterThanOrEqual(3_000_000n);
    const under = planOneClick(bal({ perplAusd6: need - 1n }), cond);
    expect(under.ok).toBe(false);
  });

  it("sizes from collateral after the loss when a deposit makes room", () => {
    // 80% of the wallet buys a deposit well past $10.
    const p = planOneClick(bal(), {
      ...cond,
      targetMonWei: (3_691n * WEI * 80n) / 100n,
    });
    if (!p.ok) throw new Error("ok");
    expect(p.depositAusd6).toBeGreaterThanOrEqual(10_000_000n);
    const after = p.tradeAusd6 - addLossReserve6(LOSS);
    expect(p.addLossReserve6).toBe(addLossReserve6(LOSS));
    expect(p.orderNotional6).toBe(
      (after * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
    );
  });

  it("never offers more than the trade route's own cap allows", () => {
    // Property sweep: free balance x loss. Whatever the planner offers, the
    // route's addCapUsd must allow, or the press fails after the leash.
    for (let free = 1; free <= 80; free += 0.37) {
      for (let loss = 0.01; loss <= 40; loss += 1.13) {
        const free6 = BigInt(Math.round(free * 1e6));
        const loss6 = BigInt(Math.round(loss * 1e6));
        const p = planOneClick(bal({ perplAusd6: free6 }), {
          ...cond,
          addLoss6: loss6,
        });
        if (!p.ok) continue;
        // Against the collateral the plan says it will have, deposit included.
        const cap = addCapUsd(Number(p.tradeAusd6) / 1e6, loss, 1);
        expect(Number(p.orderNotional6) / 1e6).toBeLessThanOrEqual(cap + 1e-6);
      }
    }
  });

  it("does not change anything when there is no loss", () => {
    const a = planOneClick(bal(), { ...cond, addLoss6: 0n });
    const b = planOneClick(bal(), { ...cond, addLoss6: undefined });
    expect(a).toEqual(b);
    if (!a.ok) throw new Error("ok");
    expect(a.addLossReserve6).toBe(0n);
  });

  it("keeps the plain minimum reason when the loss is not the cause", () => {
    const p = planOneClick(bal({ perplAusd6: 2_000_000n }), {
      ...cond,
      addLoss6: 100_000n,
      minTrade6: 1_000_000n,
    });
    expect(p.ok).toBe(false);
    if (p.ok) throw new Error("blocked");
    expect(p.reason).toBe("below_min_order");
  });

  it("recovery of a pending deposit is blocked the same way", () => {
    const r = planDepositRecovery(bal({ perplAusd6: 0n }), cond, FREE);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("blocked");
    expect(r.reason).toBe("add_loss");
  });
});

describe("planWithRouteQuote when the add is blocked", () => {
  it("asks no route for a price and swaps nothing", async () => {
    const quote = vi.fn();
    const r = await planWithRouteQuote(bal(), cond, quote);
    expect(r.plan.ok).toBe(false);
    expect(r.swap).toBeNull();
    expect(quote).not.toHaveBeenCalled();
  });
});

describe("orderNotionalAfterDeposit with a loss reserve", () => {
  it("takes the loss off before re-applying the headroom", () => {
    const reserve = addLossReserve6(LOSS);
    const trade = 32_228_621n;
    const fund = (have: bigint) =>
      (have * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n;
    const plan = {
      depositAusd6: 12_000_000n,
      tradeAusd6: trade,
      addLossReserve6: reserve,
      orderNotional6: fund(trade - reserve),
    };
    const full = orderNotionalAfterDeposit(plan, 12_000_000n);
    const short = orderNotionalAfterDeposit(plan, 11_000_000n);
    expect(full).toBe(plan.orderNotional6);
    expect(short).toBe(fund(trade - 1_000_000n - reserve));
    expect(short).toBeLessThan(full);
    // Without the reserve the shrink would be sized from far too much.
    const naive = orderNotionalAfterDeposit(
      { ...plan, addLossReserve6: 0n },
      11_000_000n,
    );
    expect(naive).toBeGreaterThan(short);
  });
});

describe("planKeyFor", () => {
  it("changes with the side, so a long's plan never runs as a short", () => {
    expect(planKeyFor(null, 10, "long")).not.toBe(
      planKeyFor(null, 10, "short"),
    );
    expect(planKeyFor(30, 10)).toBe(planKeyFor(30, 10, "long"));
  });
});

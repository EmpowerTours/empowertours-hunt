import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { SwapBelowMinimum, runAusdSwap, type RouteQuotes } from "./ausd-route";
import { fundPerpl, type FundClients } from "./deposit";
import {
  orderNotionalAfterDeposit,
  type Balances,
  type Conditions,
} from "./oneclick";
import { runPlan } from "./oneclick-run";
import { planWithRouteQuote } from "./route-plan";

// A mocked four-step Invest run: swap -> deposit -> leash -> trade, with the
// swap priced by a model pool and the deposit run through the real fundPerpl
// against fake clients. No chain, no money.
const WEI = 10n ** 18n;
const OWNER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;
const account = { address: OWNER } as never;

const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.0078419, // the perp price the 2026-12-07 plan used
  minDeposit6: 12_078_927n,
  minTrade6: 12_078_927n,
  gasReserveWei: WEI / 10n,
  slippageBps: 200n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};
const bal: Balances = {
  walletMonWei: 3_691n * WEI,
  walletAusd6: 181_028n, // what the wallet held before the swap
  perplAusd6: 0n,
};

const payout = (spot: number) => (monWei: bigint) => {
  const mon = Number(monWei) / 1e18;
  return BigInt(Math.floor(mon * spot * (1 - mon / 200_000) * 1e6));
};

function fakeChain(ausdAfterSwap: () => bigint) {
  const writes: string[] = [];
  const clients: FundClients = {
    pub: {
      readContract: (async (a: { functionName: string }) => {
        if (a.functionName === "balanceOf") return ausdAfterSwap();
        if (a.functionName === "allowance") return 10n ** 12n;
        if (a.functionName === "getAccountByAddr") return { accountId: 5273n };
        throw new Error(a.functionName);
      }) as never,
      simulateContract: (async () => ({})) as never,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    },
    wallet: {
      writeContract: (async (a: { functionName: string }) => {
        writes.push(a.functionName);
        return "0x01" as Hex;
      }) as never,
    },
  };
  return { clients, writes };
}

async function run(planPrice: number, pressPrice: number) {
  const routed = await planWithRouteQuote(bal, cond, async (m) => ({
    v4: payout(planPrice)(m),
    desk: null,
    deskAvailable: null,
  }));
  if (!routed.plan.ok || !routed.swap) throw new Error("plan");
  const { plan, swap } = routed;
  let wallet = bal.walletAusd6;
  const chain = fakeChain(() => wallet);
  const trade = vi.fn(async () => "filled");
  const leash = vi.fn(async () => "0xd");
  let deposited = 0n;
  const result = await runPlan(
    plan.steps,
    {
      swap: async () => {
        const q = async (): Promise<RouteQuotes> => ({
          v4: payout(pressPrice)(plan.swapMonWei),
          desk: null,
          deskAvailable: null,
        });
        const r = await runAusdSwap(
          plan.swapMonWei,
          {
            quote: q,
            v4: async () => ({
              hash: "0xs" as Hex,
              ausdOut: payout(pressPrice)(plan.swapMonWei),
            }),
            desk: async () => {
              throw new Error("desk");
            },
          },
          undefined,
          { minAusdOut: swap.minAusd6 },
        );
        wallet += r.ausdOut;
        return r.hash;
      },
      deposit: async () => {
        const r = await fundPerpl(account, plan.depositAusd6, chain.clients);
        deposited = r.amount6dp;
        return r.txHash;
      },
      leash,
      trade,
    },
    (_s, e) => String((e as Error).message),
  );
  return { plan, swap, result, deposited, leash, trade, writes: chain.writes };
}

describe("mocked Invest run with a route-sized plan", () => {
  it("lands the whole planned deposit when the pool pays what it quoted", async () => {
    const r = await run(0.00735, 0.00735);
    expect(r.result.ok).toBe(true);
    expect(r.deposited).toBe(r.plan.depositAusd6);
    // No shortfall, so the order keeps the plan's size.
    expect(orderNotionalAfterDeposit(r.plan, r.deposited)).toBe(
      r.plan.orderNotional6,
    );
    expect(r.trade).toHaveBeenCalled();
  });

  it("still covers the deposit when the price slips 0.5% before the press", async () => {
    const r = await run(0.00735, 0.00735 * 0.995);
    expect(r.result.ok).toBe(true);
    expect(r.deposited).toBe(r.plan.depositAusd6);
  });

  it("refuses the swap, sends nothing and stops when the price fell past the minimum", async () => {
    const r = await run(0.00735, 0.00735 * 0.97);
    expect(r.result.ok).toBe(false);
    expect(r.result.failedAt).toBe("swap");
    const failed = r.result.outcomes.find((o) => !o.ok);
    expect(failed?.nothingSent).toBe(true);
    expect(failed?.error).toMatch(/Nothing was sent/);
    expect(r.writes).toEqual([]);
    expect(r.leash).not.toHaveBeenCalled();
    expect(r.trade).not.toHaveBeenCalled();
  });

  it("the guard is a SwapBelowMinimum, not a generic failure", () => {
    expect(new SwapBelowMinimum(1n, 2n).nothingSent).toBe(true);
  });
});

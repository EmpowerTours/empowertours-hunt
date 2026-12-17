import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseError, ContractFunctionRevertedError, type Hex } from "viem";
import type { RouteQuotes } from "./ausd-route";
import {
  orderNotionalAfterDeposit,
  type Balances,
  type Conditions,
} from "./oneclick";
import { runPlan } from "./oneclick-run";
import { planWithRouteQuote } from "./route-plan";
import { clearPending } from "./pending-deposit";
import { addCapUsd } from "./add-loss";

// A mocked Invest run against an account holding a losing MON long, the
// 2026-12-08 case: $20.228621 free, a $19.26 loss on 1,680 MON. The fake trade
// route applies the REAL addCapUsd, so a plan the screen offers and the route
// refuses shows up here as a failed run. No network, no money.
const chain = vi.hoisted(() => ({
  ausd: 0n,
  accountId: null as bigint | null,
  writes: [] as { fn: string; amount: bigint }[],
  readFailsAfterSwap: false,
  readFailsBeforeSwap: false,
  failDeposit: false,
  swapped: false,
  swapCalls: 0,
  landing: 1,
  spot: 0.0072,
}));

vi.mock("./swap", async (orig) => ({
  ...(await orig<typeof import("./swap")>()),
  publicClient: () => ({
    readContract: async (a: { functionName: string }) => {
      if (a.functionName === "balanceOf") {
        if (chain.readFailsBeforeSwap && !chain.swapped)
          throw new Error("rpc down");
        if (chain.readFailsAfterSwap && chain.swapped)
          throw new Error("rpc down");
        return chain.ausd;
      }
      if (a.functionName === "allowance") return 10n ** 15n;
      if (a.functionName === "getAccountByAddr") {
        if (chain.accountId === null) throw revert("AccountDoesNotExist");
        return { accountId: chain.accountId };
      }
      throw new Error(a.functionName);
    },
    simulateContract: async () => ({}),
    waitForTransactionReceipt: async () => ({ status: "success" }),
  }),
  walletClientFor: () => ({
    writeContract: async (a: { functionName: string; args: bigint[] }) => {
      if (a.functionName === "approve") return "0xaa" as Hex;
      if (chain.failDeposit) throw new Error("insufficient funds for gas");
      chain.writes.push({ fn: a.functionName, amount: a.args[0] });
      chain.ausd -= a.args[0];
      if (a.functionName === "createAccount") chain.accountId = 7n;
      return "0xbb" as Hex;
    },
  }),
}));

const pool = async (monWei: bigint): Promise<RouteQuotes> => ({
  v4: BigInt(Math.floor((Number(monWei) / 1e18) * chain.spot * 1e6)),
  desk: null,
  deskAvailable: null,
});

vi.mock("./ausd-route", async (orig) => ({
  ...(await orig<typeof import("./ausd-route")>()),
  swapMonToAusd: vi.fn(async (_a: unknown, monWei: bigint) => {
    chain.swapCalls++;
    const quoted = (await pool(monWei)).v4 as bigint;
    const out = BigInt(Math.floor(Number(quoted) * chain.landing));
    chain.ausd += out;
    chain.swapped = true;
    return { route: "v4", hash: "0xcc" as Hex, ausdOut: out };
  }),
}));
vi.mock("./sign", () => ({
  signAndAnchorCota: vi.fn(),
  newBrowserNonce: () => "n",
}));

import { buildRunners, type Carry } from "./oneclick-steps";

function revert(errorName: string): Error {
  const inner = Object.create(ContractFunctionRevertedError.prototype);
  inner.data = { errorName, args: [] };
  inner.message = "reverted";
  const outer = Object.create(BaseError.prototype);
  outer.message = "The contract function reverted";
  outer.cause = inner;
  outer.walk = (fn: (e: unknown) => boolean) => (fn(inner) ? inner : null);
  return outer;
}

const WEI = 10n ** 18n;
const OWNER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;
const SAVED = 0n;
const FREE = 20_228_621n;
const LOSS_USD = 19.2612;
const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.0074,
  addLoss6: 19_261_200n,
  minDeposit6: 10_000_000n,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};
const ceilings = {
  venue: "perpl",
  markets: ["MON"],
  maxNotionalUsdE6: 1n,
  maxLeverageX100: 100n,
  maxDailyLossUsdE6: 1n,
  maxTradesPerDay: 1,
  durationSeconds: 1n,
} as never;

const sent: { targetNotionalUsd: number }[] = [];
let venueFree6 = FREE;
beforeEach(() => {
  Object.assign(chain, {
    ausd: SAVED,
    accountId: 5273n,
    writes: [],
    readFailsAfterSwap: false,
    readFailsBeforeSwap: false,
    failDeposit: false,
    swapped: false,
    swapCalls: 0,
    landing: 1,
    spot: 0.0072,
  });
  clearPending(OWNER);
  sent.length = 0;
  venueFree6 = FREE;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      sent.push(body);
      // The trade route's own check, with the same function.
      const cap = addCapUsd(Number(venueFree6) / 1e6, LOSS_USD, 1);
      if (cap <= 0 || body.targetNotionalUsd > cap)
        return {
          ok: true,
          json: async () => ({
            allowed: false,
            reason: "no_collateral",
            filled: false,
          }),
        };
      return { ok: true, json: async () => ({ filled: true, accepted: true }) };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function press(opts: {
  targetMonWei: bigint | null;
  landing?: number;
  planLoss6?: bigint;
}) {
  chain.landing = opts.landing ?? 1;
  const bal: Balances = {
    walletMonWei: 3_691n * WEI,
    walletAusd6: chain.ausd,
    perplAusd6: FREE,
  };
  const routed = await planWithRouteQuote(
    bal,
    {
      ...cond,
      targetMonWei: opts.targetMonWei,
      addLoss6: opts.planLoss6 ?? cond.addLoss6,
    },
    pool,
  );
  if (!routed.plan.ok) return { routed, ran: false as const };
  const { plan, swap } = routed;
  const carry: Carry = { digest: "d", wentThroughOrderBook: null };
  const runners = buildRunners({
    account: { address: OWNER } as never,
    plan,
    ceilings,
    market: "MON",
    side: "long",
    notionalUsd: Number(plan.orderNotional6) / 1e6,
    leverageX: 1,
    carry,
    swapMinAusd6: swap?.minAusd6,
    minOrder6: 3_000_000n,
  });
  // Deposits land in the venue's free balance in the mock, as on chain.
  const origDeposit = runners.deposit;
  if (origDeposit)
    runners.deposit = async () => {
      const r = await origDeposit();
      venueFree6 = FREE + (carry.depositedAusd6 ?? 0n);
      return r;
    };
  const result = await runPlan(plan.steps, runners, (_s, e) =>
    String((e as Error).message),
  );
  return { routed, ran: true as const, plan, carry, result };
}

describe("mocked Invest run against a losing long", () => {
  it("existing $20.23, no new MON: blocked before any step, nothing swapped, sent or deposited", async () => {
    const r = await press({ targetMonWei: null });
    expect(r.ran).toBe(false);
    if (r.routed.plan.ok) throw new Error("blocked");
    expect(r.routed.plan.reason).toBe("add_loss");
    expect(chain.swapCalls).toBe(0);
    expect(chain.writes).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("a share under the $10 deposit minimum is blocked the same way, not offered $19.72", async () => {
    const r = await press({ targetMonWei: (3_691n * WEI * 5n) / 100n });
    expect(r.ran).toBe(false);
    if (r.routed.plan.ok) throw new Error("blocked");
    expect(r.routed.plan.reason).toBe("add_loss");
  });

  it("80% of the wallet makes room: swap, deposit, trade all succeed under the route's cap", async () => {
    const r = await press({ targetMonWei: (3_691n * WEI * 80n) / 100n });
    if (!r.ran) throw new Error("expected a plan");
    expect(r.result.ok).toBe(true);
    expect(chain.swapCalls).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].targetNotionalUsd).toBe(Number(r.plan.orderNotional6) / 1e6);
    expect(sent[0].targetNotionalUsd).toBeGreaterThanOrEqual(3);
  });

  it("a short swap landing still ends under the route's cap", async () => {
    const r = await press({
      targetMonWei: (3_691n * WEI * 80n) / 100n,
      landing: 0.975,
    });
    if (!r.ran) throw new Error("expected a plan");
    expect(r.result.ok).toBe(true);
    expect(sent[0].targetNotionalUsd).toBeLessThan(
      Number(r.plan.orderNotional6) / 1e6,
    );
  });

  it("control: the old planner, blind to the loss, fails at the trade step", async () => {
    const r = await press({ targetMonWei: null, planLoss6: 0n });
    if (!r.ran) throw new Error("old planner offers a plan");
    expect(r.plan.orderNotional6).toBe(19_722_905n);
    // The route refuses it: this is the failure the user saw.
    expect(sent[0].targetNotionalUsd).toBeGreaterThan(0.99);
    expect(r.result.ok).toBe(false);
  });
});

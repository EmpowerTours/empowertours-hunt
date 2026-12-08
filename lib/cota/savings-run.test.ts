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
import { splitAusd } from "./savings";

// A mocked four-step Invest run (swap -> deposit -> leash -> trade) through the
// REAL buildRunners and the REAL fundPerpl, with a fake chain underneath: a
// wallet that already holds AUSD (savings), a Uniswap pool, and a Perpl account.
// No network, no money.
const chain = vi.hoisted(() => ({
  ausd: 0n,
  accountId: null as bigint | null,
  writes: [] as { fn: string; amount: bigint }[],
  readFailsAfterSwap: false,
  readFailsBeforeSwap: false,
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
const SAVED = 500_000_000n; // 500 AUSD already saved, from earlier presses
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
beforeEach(() => {
  Object.assign(chain, {
    ausd: SAVED,
    accountId: 5273n,
    writes: [],
    readFailsAfterSwap: false,
    readFailsBeforeSwap: false,
    swapped: false,
    swapCalls: 0,
    landing: 1,
    spot: 0.0072,
  });
  sent.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ filled: true, accepted: true }) };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function invest(opts: {
  bps: bigint;
  perpl?: bigint;
  landing?: number;
  targetMonWei?: bigint | null;
}) {
  chain.landing = opts.landing ?? 1;
  const bal: Balances = {
    walletMonWei: 3_000n * WEI,
    walletAusd6: chain.ausd,
    perplAusd6: opts.perpl ?? 0n,
  };
  const routed = await planWithRouteQuote(
    bal,
    { ...cond, savingsBps: opts.bps, targetMonWei: opts.targetMonWei ?? null },
    pool,
  );
  if (!routed.plan.ok || !routed.swap) throw new Error("expected a plan");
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
    swapMinAusd6: swap.minAusd6,
    minOrder6: 3_000_000n,
  });
  const result = await runPlan(plan.steps, runners, (_s, e) =>
    String((e as Error).message),
  );
  return { plan, swap, carry, result };
}

describe("mocked Invest run with savings", () => {
  it("default 10%: swaps once, deposits the rest, keeps the savings, leaves the old AUSD alone", async () => {
    const r = await invest({ bps: 1_000n });
    expect(r.result.ok).toBe(true);
    expect(chain.swapCalls).toBe(1);
    const received = r.carry.receivedAusd6!;
    const { savings6, deposit6 } = splitAusd(received, 1_000n);
    expect(chain.writes).toEqual([
      { fn: "depositCollateral", amount: deposit6 },
    ]);
    // The wallet keeps what it had plus the savings cut, to the unit.
    expect(chain.ausd).toBe(SAVED + savings6);
    // The deposit covers the plan's guaranteed part and the order is whole.
    expect(deposit6).toBeGreaterThanOrEqual(r.plan.depositAusd6);
    expect(r.carry.depositedAusd6).toBe(deposit6);
    expect(sent[0].targetNotionalUsd).toBe(Number(r.plan.orderNotional6) / 1e6);
    // Shown before the press: the same split, off the quote.
    expect(r.swap.savingsAusd6 + r.swap.perplAusd6).toBe(r.swap.expectedAusd6);
    expect(received).toBe(r.swap.expectedAusd6);
    expect(savings6).toBe(r.swap.savingsAusd6);
    expect(deposit6).toBe(r.swap.perplAusd6);
  });

  it("0%: everything the swap delivered goes to Perpl, old AUSD untouched", async () => {
    const r = await invest({ bps: 0n });
    expect(r.result.ok).toBe(true);
    const received = r.carry.receivedAusd6!;
    expect(chain.writes).toEqual([
      { fn: "depositCollateral", amount: received },
    ]);
    expect(chain.ausd).toBe(SAVED);
  });

  it("a custom 25%", async () => {
    const r = await invest({ bps: 2_500n });
    expect(r.result.ok).toBe(true);
    const received = r.carry.receivedAusd6!;
    const { savings6, deposit6 } = splitAusd(received, 2_500n);
    expect(chain.writes).toEqual([
      { fn: "depositCollateral", amount: deposit6 },
    ]);
    expect(chain.ausd).toBe(SAVED + savings6);
    expect(Number(savings6) / Number(received)).toBeCloseTo(0.25, 4);
  });

  it("measures the swap by its balance delta, not the wallet's balance", async () => {
    const r = await invest({ bps: 1_000n });
    // 500 AUSD was there before; only the swap's delivery was split.
    expect(r.carry.receivedAusd6! < SAVED).toBe(true);
    expect(r.carry.receivedAusd6).toBe(r.swap.expectedAusd6);
  });

  it("a short swap landing shrinks the deposit and the order, never touching savings", async () => {
    // Lands 2.5% under the quote, past the swap's 1% floor (a mock does not
    // enforce it), so the deposit part comes up under the plan's figure.
    const r = await invest({ bps: 1_000n, landing: 0.975 });
    expect(r.result.ok).toBe(true);
    const received = r.carry.receivedAusd6!;
    const { savings6, deposit6 } = splitAusd(received, 1_000n);
    expect(deposit6).toBeLessThan(r.plan.depositAusd6);
    expect(chain.writes).toEqual([
      { fn: "depositCollateral", amount: deposit6 },
    ]);
    expect(chain.ausd).toBe(SAVED + savings6);
    // The order follows the deposit that landed (PR #4 logic), deposit part only.
    const want = orderNotionalAfterDeposit(r.plan, deposit6);
    expect(want).toBeLessThan(r.plan.orderNotional6);
    expect(sent[0].targetNotionalUsd).toBe(Number(want) / 1e6);
  });

  it("new account: the Perpl part is at least 10 AUSD even at the swap's minimum", async () => {
    chain.accountId = null;
    const r = await invest({ bps: 1_000n, landing: 0.99 });
    // 0.99 of the quote is the floor the swap was held to.
    expect(r.result.ok).toBe(true);
    expect(chain.writes).toHaveLength(1);
    expect(chain.writes[0].fn).toBe("createAccount");
    expect(chain.writes[0].amount).toBeGreaterThanOrEqual(10_000_000n);
  });

  it("new account: a landing that leaves under 10 AUSD for Perpl is refused with nothing sent", async () => {
    chain.accountId = null;
    const r = await invest({ bps: 1_000n, landing: 0.9 });
    expect(r.result.ok).toBe(false);
    expect(r.result.failedAt).toBe("deposit");
    const failed = r.result.outcomes.find((o) => !o.ok)!;
    expect(failed.nothingSent).toBe(true);
    expect(failed.error).toMatch(/at least 10 AUSD/);
    expect(chain.writes).toEqual([]);
    // The swap's AUSD plus the old savings are all still in the wallet.
    expect(chain.ausd).toBe(SAVED + r.carry.receivedAusd6!);
    expect(sent).toEqual([]);
  });

  it("if the balance cannot be read after the swap, nothing is deposited", async () => {
    chain.readFailsAfterSwap = true;
    const r = await invest({ bps: 1_000n });
    expect(r.result.ok).toBe(false);
    expect(r.result.outcomes[0]).toMatchObject({ step: "swap", ok: true });
    expect(r.result.failedAt).toBe("deposit");
    expect(chain.writes).toEqual([]);
  });

  it("if the balance cannot be read before the swap, the swap is not sent", async () => {
    chain.readFailsBeforeSwap = true;
    const r = await invest({ bps: 1_000n });
    expect(r.result.failedAt).toBe("swap");
    expect(r.result.outcomes[0].nothingSent).toBe(true);
    expect(chain.swapCalls).toBe(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const RPC = process.env.FORK_RPC_URL;

// Every client in lib/ goes to the local fork, never the public endpoint.
vi.mock("@/lib/monad", async (orig) => {
  const m = await orig<typeof import("@/lib/monad")>();
  const { http: h } = await import("viem");
  return { ...m, monadTransport: () => h(process.env.FORK_RPC_URL) };
});

import { quoteExecutableRoutes } from "@/lib/cota/ausd-route";
import {
  AUSD_ABI,
  AUSD_ADDRESS,
  PERPL_ABI,
  PERPL_EXCHANGE_ADDRESS,
  fundPerpl,
  type FundClients,
} from "@/lib/cota/deposit";
import {
  orderNotionalAfterDeposit,
  type Balances,
  type Conditions,
  type Plan,
} from "@/lib/cota/oneclick";
import { runPlan } from "@/lib/cota/oneclick-run";
import { buildRunners, type Carry } from "@/lib/cota/oneclick-steps";
import { SWAP_SIZING_BPS, planWithRouteQuote } from "@/lib/cota/route-plan";
import { splitAusd } from "@/lib/cota/savings";
import { clearPending, readPending } from "@/lib/cota/pending-deposit";
import { planDepositRecovery } from "@/lib/cota/recovery";

const d = RPC ? describe : describe.skip;
const WEI = 10n ** 18n;
const SAVED = 500_000_000n; // AUSD the wallet already holds: savings

const chain = defineChain({
  id: 143,
  name: "Monad fork",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [RPC ?? "http://127.0.0.1:8549"] } },
});
const pub = createPublicClient({ chain, transport: http(RPC) });
const rpc = (method: string, params: unknown[]) =>
  pub.request({ method, params } as never) as Promise<unknown>;

const cond: Conditions = {
  enrolled: true,
  hasLeash: true, // so the run is swap -> deposit -> trade, no signature
  monUsd: 0.00783,
  minDeposit6: 10_000_000n,
  minTrade6: 10_000_000n,
  gasReserveWei: WEI / 2n,
  slippageBps: SWAP_SIZING_BPS,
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

const ausdOf = (a: `0x${string}`) =>
  pub.readContract({
    address: AUSD_ADDRESS,
    abi: AUSD_ABI,
    functionName: "balanceOf",
    args: [a],
  }) as Promise<bigint>;

const venueOf = async (a: `0x${string}`) => {
  try {
    return (
      (await pub.readContract({
        address: PERPL_EXCHANGE_ADDRESS,
        abi: PERPL_ABI,
        functionName: "getAccountByAddr",
        args: [a],
      })) as { balanceCNS: bigint }
    ).balanceCNS;
  } catch {
    return null; // no account
  }
};

async function giveAusd(to: `0x${string}`, amount: bigint) {
  // The exchange holds all collateral; borrow from it on the LOCAL fork only.
  await rpc("anvil_impersonateAccount", [PERPL_EXCHANGE_ADDRESS]);
  await rpc("anvil_setBalance", [
    PERPL_EXCHANGE_ADDRESS,
    "0x56BC75E2D63100000",
  ]);
  const w = createWalletClient({ chain, transport: http(RPC) });
  const hash = await w.writeContract({
    account: PERPL_EXCHANGE_ADDRESS,
    address: AUSD_ADDRESS,
    abi: [
      {
        name: "transfer",
        type: "function",
        stateMutability: "nonpayable",
        inputs: [
          { name: "to", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        outputs: [{ name: "", type: "bool" }],
      },
    ],
    functionName: "transfer",
    args: [to, amount],
  });
  await pub.waitForTransactionReceipt({ hash });
}

const sent: { targetNotionalUsd: number }[] = [];
// Each case sells ~1,400 MON into a thin pool. Rewind the fork after each one so
// no case (or file that runs after this) sees a pool the others have pushed.
let snapshot: unknown;
beforeEach(async () => {
  snapshot = await rpc("evm_snapshot", []);
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  });
});
afterEach(async () => {
  sent.length = 0;
  vi.unstubAllGlobals();
  await rpc("evm_revert", [snapshot]);
});

const MON_HEX = (n: bigint) => "0x" + n.toString(16);

/** A funded hunter: MON for the swap, `saved` AUSD already in the wallet. */
async function hunter(opts: { saved: bigint; account: boolean }) {
  const account = privateKeyToAccount(generatePrivateKey());
  await rpc("anvil_setBalance", [
    account.address,
    "0x" + parseEther("3700").toString(16),
  ]);
  if (opts.account) {
    // A Perpl account that already exists on chain (10 AUSD, from the exchange).
    await giveAusd(account.address, 10_000_000n);
    const wallet = createWalletClient({ account, chain, transport: http(RPC) });
    await fundPerpl(account, 10_000_000n, {
      pub: pub as unknown as FundClients["pub"],
      wallet: wallet as unknown as FundClients["wallet"],
    });
  }
  if (opts.saved > 0n) await giveAusd(account.address, opts.saved);
  return account;
}

/** Plan from the live pool, then run swap -> deposit -> trade for real. */
function stubTradeOnly() {
  // Only the trade POST is stubbed; every RPC call still goes to the fork.
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
      if (typeof u === "string" && u.startsWith("/api/cota/trade")) {
        sent.push(JSON.parse(String(init?.body)));
        return {
          ok: true,
          json: async () => ({ filled: true, accepted: true }),
        } as Response;
      }
      return realFetch(u, init);
    }),
  );
}

async function invest(
  account: ReturnType<typeof privateKeyToAccount>,
  bps: bigint,
  tamper?: (p: Plan) => Plan,
  /** Zero the wallet's MON just before the deposit, so the deposit fails. */
  breakDeposit = false,
) {
  stubTradeOnly();
  const bal: Balances = {
    walletMonWei: parseEther("3700"),
    walletAusd6: await ausdOf(account.address),
    perplAusd6: 0n, // what the PLAN sees at the venue, so it funds
  };
  const routed = await planWithRouteQuote(
    bal,
    { ...cond, savingsBps: bps },
    (m) => quoteExecutableRoutes(account.address, m),
  );
  if (!routed.plan.ok || !routed.swap) throw new Error("expected a plan");
  const plan = tamper ? tamper(routed.plan) : routed.plan;
  const carry: Carry = { digest: "d", wentThroughOrderBook: null };
  const runners = buildRunners({
    account,
    plan,
    ceilings,
    market: "MON",
    side: "long",
    notionalUsd: Number(plan.orderNotional6) / 1e6,
    leverageX: 1,
    carry,
    // Held to the minimum shown, unless the test is making a bad landing.
    swapMinAusd6: tamper ? undefined : routed.swap.minAusd6,
    minOrder6: 3_000_000n,
  });
  const before = await ausdOf(account.address);
  const run = breakDeposit
    ? {
        ...runners,
        deposit: async () => {
          await rpc("anvil_setBalance", [account.address, "0x0"]);
          return runners.deposit();
        },
      }
    : runners;
  const result = await runPlan(plan.steps, run, (_s, e) =>
    String((e as Error).message),
  );
  return { plan, swap: routed.swap, carry, result, before };
}

d(
  "Invest with savings against the real Uniswap v4 pool and Perpl (fork)",
  () => {
    it("default 10%: new account gets the rest, the old AUSD and the savings stay", async () => {
      const a = await hunter({ saved: SAVED, account: false });
      const r = await invest(a, 1_000n);
      expect(r.result.ok).toBe(true);
      const received = r.carry.receivedAusd6!;
      const { savings6, deposit6 } = splitAusd(received, 1_000n);
      console.log(
        "SPLIT 10%: swap paid",
        Number(received) / 1e6,
        "-> savings",
        Number(savings6) / 1e6,
        "perpl",
        Number(deposit6) / 1e6,
        "| shown expect",
        Number(r.swap.expectedAusd6) / 1e6,
        "min",
        Number(r.swap.minAusd6) / 1e6,
      );
      // The wallet kept the 500 it had plus the savings cut, to the unit.
      expect(await ausdOf(a.address)).toBe(SAVED + savings6);
      expect(await venueOf(a.address)).toBe(deposit6);
      expect(deposit6).toBeGreaterThanOrEqual(10_000_000n); // new-account minimum
      expect(deposit6).toBeGreaterThanOrEqual(r.swap.minPerplAusd6);
      expect(r.carry.depositedAusd6).toBe(deposit6);
      // Whole deposit landed, so the order keeps the plan's size.
      expect(sent[0].targetNotionalUsd).toBe(
        Number(r.plan.orderNotional6) / 1e6,
      );
      expect(r.plan.orderNotional6).toBeGreaterThanOrEqual(3_000_000n);
    });

    it("0%: all of the swap's AUSD goes to Perpl, the old AUSD stays", async () => {
      const a = await hunter({ saved: SAVED, account: false });
      const r = await invest(a, 0n);
      expect(r.result.ok).toBe(true);
      expect(await venueOf(a.address)).toBe(r.carry.receivedAusd6);
      expect(await ausdOf(a.address)).toBe(SAVED);
    });

    it("a custom 25%", async () => {
      const a = await hunter({ saved: SAVED, account: false });
      const r = await invest(a, 2_500n);
      expect(r.result.ok).toBe(true);
      const received = r.carry.receivedAusd6!;
      const { savings6, deposit6 } = splitAusd(received, 2_500n);
      expect(await ausdOf(a.address)).toBe(SAVED + savings6);
      expect(await venueOf(a.address)).toBe(deposit6);
      expect(deposit6).toBeGreaterThanOrEqual(10_000_000n);
    });

    it("existing AUSD is never used, even with an account to top up", async () => {
      const a = await hunter({ saved: SAVED, account: true });
      const before = (await venueOf(a.address))!;
      const r = await invest(a, 1_000n);
      expect(r.result.ok).toBe(true);
      const { savings6, deposit6 } = splitAusd(r.carry.receivedAusd6!, 1_000n);
      expect(await ausdOf(a.address)).toBe(SAVED + savings6);
      expect(await venueOf(a.address)).toBe(before + deposit6);
    });

    it("a short swap landing: smaller deposit, smaller order, savings untouched", async () => {
      const a = await hunter({ saved: SAVED, account: true });
      const before = (await venueOf(a.address))!;
      // Sell 4% less MON than planned (and drop the floor), as a bad landing.
      const r = await invest(a, 1_000n, (p) => ({
        ...p,
        swapMonWei: (p.swapMonWei * 96n) / 100n,
      }));
      expect(r.result.ok).toBe(true);
      const { savings6, deposit6 } = splitAusd(r.carry.receivedAusd6!, 1_000n);
      expect(deposit6).toBeLessThan(r.plan.depositAusd6);
      expect(await ausdOf(a.address)).toBe(SAVED + savings6);
      expect(await venueOf(a.address)).toBe(before + deposit6);
      const want = orderNotionalAfterDeposit(r.plan, deposit6);
      expect(want).toBeLessThan(r.plan.orderNotional6);
      expect(sent[0].targetNotionalUsd).toBe(Number(want) / 1e6);
    });

    it("new account: a landing that leaves under 10 AUSD for Perpl is refused, nothing sent, AUSD kept", async () => {
      const a = await hunter({ saved: SAVED, account: false });
      const r = await invest(a, 1_000n, (p) => ({
        ...p,
        swapMonWei: (p.swapMonWei * 96n) / 100n,
      }));
      expect(r.result.ok).toBe(false);
      expect(r.result.failedAt).toBe("deposit");
      expect(r.result.outcomes.find((o) => !o.ok)?.nothingSent).toBe(true);
      // No Perpl account, no approval spent, nothing traded; every AUSD is home.
      expect(await venueOf(a.address)).toBeNull();
      expect(await ausdOf(a.address)).toBe(SAVED + r.carry.receivedAusd6!);
      expect(sent).toEqual([]);
    });

    describe("a deposit that fails after the real swap", () => {
      /** The retry the screen builds from the record: deposit-only plan. */
      async function retry(account: ReturnType<typeof privateKeyToAccount>) {
        stubTradeOnly();
        const rec = readPending(account.address);
        if (!rec) throw new Error("no pending record");
        const plan = planDepositRecovery(
          {
            walletMonWei: await pub.getBalance({ address: account.address }),
            walletAusd6: await ausdOf(account.address),
            perplAusd6: 0n,
          },
          { ...cond, savingsBps: 1_000n },
          BigInt(rec.perplAusd6),
        );
        if (!plan.ok) throw new Error("recovery plan blocked");
        const carry: Carry = { digest: "d", wentThroughOrderBook: null };
        const runners = buildRunners({
          account,
          plan,
          ceilings,
          market: "MON",
          side: "long",
          notionalUsd: Number(plan.orderNotional6) / 1e6,
          leverageX: 1,
          carry,
          minOrder6: 3_000_000n,
          pending: rec,
        });
        const result = await runPlan(plan.steps, runners, (_s, e) =>
          String((e as Error).message),
        );
        return { plan, rec, result };
      }

      it("the retry deposits the Perpl share, does not swap again, and keeps the savings", async () => {
        const a = await hunter({ saved: SAVED, account: false });
        clearPending(a.address);
        const first = await invest(a, 1_000n, undefined, true);
        expect(first.result.failedAt).toBe("deposit");
        const rec = readPending(a.address)!;
        const { savings6, deposit6 } = splitAusd(
          first.carry.receivedAusd6!,
          1_000n,
        );
        expect(BigInt(rec.perplAusd6)).toBe(deposit6);
        // Nothing at Perpl yet; all AUSD is in the wallet.
        expect(await venueOf(a.address)).toBeNull();
        expect(await ausdOf(a.address)).toBe(
          SAVED + first.carry.receivedAusd6!,
        );

        // Gas comes back; the retry runs.
        await rpc("anvil_setBalance", [a.address, MON_HEX(parseEther("2000"))]);
        const monBefore = await pub.getBalance({ address: a.address });
        const r = await retry(a);
        expect(r.result.ok).toBe(true);
        expect(r.plan.steps).toEqual(["deposit", "trade"]);
        const monAfter = await pub.getBalance({ address: a.address });
        // Only gas left the wallet: no second swap (that would be ~1,400 MON).
        expect(monBefore - monAfter).toBeLessThan(parseEther("1"));
        expect(await venueOf(a.address)).toBe(deposit6);
        expect(await ausdOf(a.address)).toBe(SAVED + savings6);
        expect(readPending(a.address)).toBeNull();
        expect(deposit6).toBeGreaterThanOrEqual(10_000_000n);
      });

      it("the retry deposits the record and nothing more, even if more AUSD arrives", async () => {
        const a = await hunter({ saved: SAVED, account: false });
        clearPending(a.address);
        const first = await invest(a, 1_000n, undefined, true);
        expect(first.result.failedAt).toBe("deposit");
        const rec = readPending(a.address)!;
        await rpc("anvil_setBalance", [a.address, MON_HEX(parseEther("2000"))]);
        await giveAusd(a.address, 1_000_000_000n); // 1,000 AUSD more arrives
        const walletBefore = await ausdOf(a.address);
        const r = await retry(a);
        expect(r.result.ok).toBe(true);
        expect(await venueOf(a.address)).toBe(BigInt(rec.perplAusd6));
        expect(await ausdOf(a.address)).toBe(
          walletBefore - BigInt(rec.perplAusd6),
        );
      });
    });
  },
);

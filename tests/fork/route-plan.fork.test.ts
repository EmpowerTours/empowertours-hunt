import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const RPC = process.env.FORK_RPC_URL;

// Send every client in lib/ to the local fork. Without this the transport's
// second leg would point at the real public endpoint.
vi.mock("@/lib/monad", async (orig) => {
  const m = await orig<typeof import("@/lib/monad")>();
  const { http: h } = await import("viem");
  return { ...m, monadTransport: () => h(process.env.FORK_RPC_URL) };
});

import {
  SwapBelowMinimum,
  quoteAusdRoutes,
  quoteExecutableRoutes,
  swapMonToAusd,
} from "@/lib/cota/ausd-route";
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
} from "@/lib/cota/oneclick";
import {
  SWAP_SLIPPAGE_BPS,
  SWAP_SIZING_BPS,
  planWithRouteQuote,
} from "@/lib/cota/route-plan";

const d = RPC ? describe : describe.skip;
const WEI = 10n ** 18n;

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
  hasLeash: true,
  monUsd: 0.00783, // the PERP price: seeds the plan, never sizes it
  minDeposit6: 10_000_000n,
  minTrade6: 10_000_000n,
  gasReserveWei: WEI / 2n,
  slippageBps: SWAP_SIZING_BPS,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};

d(
  "route-sized Invest plan against the real Uniswap v4 pool and Perpl (fork)",
  () => {
    it("quotes 1,547.5461 MON from the live pool and desk", async () => {
      const q = await quoteAusdRoutes(1_547_546_161_693_445_549_605n);
      console.log(
        "QUOTE 1547.5461 MON ->",
        "v4",
        q.v4 === null ? null : Number(q.v4) / 1e6,
        "desk",
        q.desk === null ? null : Number(q.desk) / 1e6,
        "deskAvailable",
        q.deskAvailable === null ? null : Number(q.deskAvailable) / 1e6,
      );
      expect(q.v4 === null && q.desk === null).toBe(false);
    });

    it("plans from the pool, swaps through the real code, and the deposit lands whole", async () => {
      const key = generatePrivateKey();
      const account = privateKeyToAccount(key);
      await rpc("anvil_setBalance", [
        account.address,
        "0x" + parseEther("3700").toString(16),
      ]);
      const bal: Balances = {
        walletMonWei: parseEther("3700"),
        walletAusd6: 0n,
        perplAusd6: 0n,
      };

      const routed = await planWithRouteQuote(bal, cond, (m) =>
        quoteExecutableRoutes(account.address, m),
      );
      if (!routed.plan.ok || !routed.swap)
        throw new Error("expected a routed plan");
      const { plan, swap } = routed;
      console.log(
        "PLAN sell",
        Number(plan.swapMonWei) / 1e18,
        "MON via",
        swap.route,
        "expect",
        Number(swap.expectedAusd6) / 1e6,
        "min",
        Number(swap.minAusd6) / 1e6,
        "deposit",
        Number(plan.depositAusd6) / 1e6,
      );
      expect(swap.minAusd6).toBeGreaterThanOrEqual(plan.depositAusd6);

      // The real swap code, floored at what the hunter was shown.
      const s = await swapMonToAusd(account, plan.swapMonWei, undefined, {
        slippageBps: SWAP_SLIPPAGE_BPS,
        minAusdOut: swap.minAusd6,
      });
      console.log("SWAP landed", Number(s.ausdOut) / 1e6, "AUSD via", s.route);
      expect(s.ausdOut).toBeGreaterThanOrEqual(swap.minAusd6);

      const wallet = createWalletClient({
        account,
        chain,
        transport: http(RPC),
      });
      const clients: FundClients = {
        pub: pub as unknown as FundClients["pub"],
        wallet: wallet as unknown as FundClients["wallet"],
      };
      const r = await fundPerpl(account, plan.depositAusd6, clients);
      expect(r.amount6dp).toBe(plan.depositAusd6); // not short
      expect(orderNotionalAfterDeposit(plan, r.amount6dp)).toBe(
        plan.orderNotional6,
      );
      const info = (await pub.readContract({
        address: PERPL_EXCHANGE_ADDRESS,
        abi: PERPL_ABI,
        functionName: "getAccountByAddr",
        args: [account.address],
      })) as { balanceCNS: bigint };
      expect(info.balanceCNS).toBe(plan.depositAusd6);
      // Whatever the swap paid above the deposit stays in the wallet.
      expect(
        (await pub.readContract({
          address: AUSD_ADDRESS,
          abi: AUSD_ABI,
          functionName: "balanceOf",
          args: [account.address],
        })) as bigint,
      ).toBe(s.ausdOut - plan.depositAusd6);
    });

    it("ignores AUSD already in the wallet: the plan is the same", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      const mk = (walletAusd6: bigint): Balances => ({
        walletMonWei: parseEther("3700"),
        walletAusd6,
        perplAusd6: 0n,
      });
      const quote = (m: bigint) => quoteExecutableRoutes(account.address, m);
      const a = await planWithRouteQuote(mk(0n), cond, quote);
      const b = await planWithRouteQuote(mk(9_000_000n), cond, quote);
      if (!a.plan.ok || !b.plan.ok || !b.swap)
        throw new Error("expected a routed plan");
      // Still buys the whole ~10 AUSD deposit; the 9 AUSD is savings.
      expect(Number(b.swap.expectedAusd6)).toBeGreaterThan(10_000_000);
      expect(b.plan.depositAusd6).toBe(a.plan.depositAusd6);
    });

    it("drops a desk quote this wallet cannot run, so the shown price is the one it gets", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      await rpc("anvil_setBalance", [
        account.address,
        "0x" + parseEther("3700").toString(16),
      ]);
      const mon = parseEther("1547.5461616934456");
      const raw = await quoteAusdRoutes(mon);
      const exec = await quoteExecutableRoutes(account.address, mon);
      console.log(
        "RAW desk",
        Number(raw.desk) / 1e6,
        "v4",
        Number(raw.v4) / 1e6,
        "| EXECUTABLE desk",
        exec.desk === null ? "refused" : Number(exec.desk) / 1e6,
      );
      if ((raw.desk ?? 0n) > (raw.v4 ?? 0n)) expect(exec.desk).toBeNull();
    });

    it("refuses, sending nothing, when the shown minimum is above what the pool pays", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      await rpc("anvil_setBalance", [
        account.address,
        "0x" + parseEther("500").toString(16),
      ]);
      const mon = parseEther("300");
      const q = await quoteAusdRoutes(mon);
      const best =
        (q.v4 ?? 0n) > (q.desk ?? 0n) ? (q.v4 as bigint) : (q.desk as bigint);
      const err = await swapMonToAusd(account, mon, undefined, {
        minAusdOut: best + best / 20n, // 5% above what the pool pays now
      }).catch((e) => e);
      expect(err).toBeInstanceOf(SwapBelowMinimum);
      expect(await pub.getTransactionCount({ address: account.address })).toBe(
        0,
      );
    });
  },
);

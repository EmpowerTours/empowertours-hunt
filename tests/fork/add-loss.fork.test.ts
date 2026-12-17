import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
} from "viem";
import {
  AUSD_ADDRESS,
  PERPL_ABI,
  PERPL_EXCHANGE_ADDRESS,
} from "@/lib/cota/deposit";
import { planOneClick, type Conditions } from "@/lib/cota/oneclick";
import { addLoss6For, type PositionView } from "@/lib/cota/venue/position-view";

// Fork test for adding to a LOSING position, on the real account state.
//
// Account 5273 (wallet 0xE2ab…8395), read on a local anvil fork of Monad
// mainnet: a MON long of 1,680 at $0.019329, far under water, with ~$20.23 free.
// On 2026-12-08 the screen offered "Invest $19.72" and the trade route refused
// it. Here the real exchange is asked, by impersonating that wallet on the FORK
// ONLY, what an add really costs, and the planner is held to it: whatever the
// screen offers, Perpl must accept.
//
//   anvil --fork-url https://rpc.monad.xyz --chain-id 143 --port 8549 &
//   FORK_RPC_URL=http://127.0.0.1:8549 \
//     npx vitest run --config vitest.fork.config.ts tests/fork/add-loss.fork.test.ts
//
// Start anvil fresh and run straight away: the exchange refuses a mark price
// older than 60 s, and a fork cannot refresh it, so every send here sets its
// block time just after the fork head's.
const RPC = process.env.FORK_RPC_URL;
const d = RPC ? describe : describe.skip;

const chain = defineChain({
  id: 143,
  name: "Monad fork",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [RPC ?? "http://127.0.0.1:8549"] } },
});
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC) });
const rpc = (method: string, params: unknown[] = []) =>
  pub.request({ method, params } as never) as Promise<unknown>;

const USER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;
const ACCOUNT = 5273n;
const MON_PERP = 10n;
const WEI = 10n ** 18n;

const EX_ABI = parseAbi([
  "function getPositionV2(uint256 perpId, uint256 accountId) view returns ((uint256 accountId,uint256 nextNodeId,uint256 prevNodeId,uint8 positionType,uint256 depositCNS,uint256 pricePNS,uint256 lotLNS,uint256 entryBlock,int256 pnlCNS,int256 deltaPnlCNS,int256 premiumPnlCNS,uint256 priceResiduePNSQ16) positionInfo, uint256 markPricePNS, bool markPriceValid)",
  "function execOrder((uint256 orderDescId,uint256 perpId,uint8 orderType,uint256 orderId,uint256 pricePNS,uint256 lotLNS,uint256 expiryBlock,bool postOnly,bool fillOrKill,bool immediateOrCancel,uint256 maxMatches,uint256 leverageHdths,uint256 lastExecutionBlock,uint256 amountCNS,uint256 maxNegPnlCollatBPS) orderDesc)",
  "function depositCollateral(uint256 amountCNS)",
]);
const ERC20_APPROVE = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

let base = "";
let headTs = 0n;
let headBn = 0n;
const rows: string[] = [];

async function readHead() {
  const b = await pub.getBlock();
  headTs = b.timestamp;
  headBn = b.number;
}
async function snapshot() {
  base = (await rpc("evm_snapshot")) as string;
  await readHead();
}
async function reset() {
  await rpc("evm_revert", [base]);
  await snapshot();
}
async function nextBlockTime() {
  await rpc("evm_setNextBlockTimestamp", [Number(headTs) + 1]);
}

async function freeAndPosition() {
  const acct = (await pub.readContract({
    address: PERPL_EXCHANGE_ADDRESS,
    abi: PERPL_ABI,
    functionName: "getAccountByAddr",
    args: [USER],
  })) as { balanceCNS: bigint; lockedBalanceCNS: bigint };
  const [pos, markPNS] = (await pub.readContract({
    address: PERPL_EXCHANGE_ADDRESS,
    abi: EX_ABI,
    functionName: "getPositionV2",
    args: [MON_PERP, ACCOUNT],
  })) as readonly [{ lotLNS: bigint; pricePNS: bigint }, bigint, boolean];
  return {
    free6: acct.balanceCNS - acct.lockedBalanceCNS,
    lots: pos.lotLNS,
    entryUsd: Number(pos.pricePNS) / 1e6,
    markUsd: Number(markPNS) / 1e6,
  };
}

/** Send an IOC market-style open-long of `lots`. True when the chain took it. */
async function sendAdd(lots: bigint, markUsd: number): Promise<boolean> {
  await nextBlockTime();
  const limit = BigInt(Math.floor(markUsd * 1e6 * 1.03));
  try {
    const hash = await wallet.writeContract({
      account: USER,
      address: PERPL_EXCHANGE_ADDRESS,
      abi: EX_ABI,
      functionName: "execOrder",
      args: [
        {
          orderDescId: 777n,
          perpId: MON_PERP,
          orderType: 0,
          orderId: 0n,
          pricePNS: limit,
          lotLNS: lots,
          expiryBlock: 0n,
          postOnly: false,
          fillOrKill: false,
          immediateOrCancel: true,
          maxMatches: 0n,
          leverageHdths: 100n,
          lastExecutionBlock: headBn + 50n,
          amountCNS: 0n,
          maxNegPnlCollatBPS: 10_000n,
        },
      ],
      gas: 3_000_000n,
    });
    const r = await pub.waitForTransactionReceipt({ hash });
    return r.status === "success";
  } catch {
    return false;
  }
}

/** The most lots the exchange itself will take right now, by bisection. */
async function chainMaxLots(markUsd: number): Promise<bigint> {
  let lo = 0n;
  let hi = 20_000n;
  let snap = (await rpc("evm_snapshot")) as string;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const ok = await sendAdd(mid, markUsd);
    // A revert consumes its snapshot, so take the next at the same state.
    await rpc("evm_revert", [snap]);
    snap = (await rpc("evm_snapshot")) as string;
    if (ok) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

const mined = async (hash: Promise<`0x${string}`>) =>
  pub.waitForTransactionReceipt({ hash: await hash });

async function topUp(amount6: bigint) {
  if (amount6 === 0n) return;
  // Borrow AUSD from the exchange on the fork only, then deposit it as the user.
  // Each block is stamped just after the last so the mark price stays fresh.
  let t = Number(headTs);
  const tick = () => rpc("evm_setNextBlockTimestamp", [++t]);
  await rpc("anvil_impersonateAccount", [PERPL_EXCHANGE_ADDRESS]);
  await rpc("anvil_setBalance", [
    PERPL_EXCHANGE_ADDRESS,
    "0x56BC75E2D63100000",
  ]);
  await tick();
  await mined(
    wallet.writeContract({
      account: PERPL_EXCHANGE_ADDRESS,
      address: AUSD_ADDRESS,
      abi: ERC20_APPROVE,
      functionName: "transfer",
      args: [USER, amount6],
    }),
  );
  await tick();
  await mined(
    wallet.writeContract({
      account: USER,
      address: AUSD_ADDRESS,
      abi: ERC20_APPROVE,
      functionName: "approve",
      args: [PERPL_EXCHANGE_ADDRESS, amount6],
    }),
  );
  await tick();
  await mined(
    wallet.writeContract({
      account: USER,
      address: PERPL_EXCHANGE_ADDRESS,
      abi: EX_ABI,
      functionName: "depositCollateral",
      args: [amount6],
    }),
  );
  await readHead();
}

const cond = (addLoss6: bigint): Conditions => ({
  enrolled: true,
  hasLeash: true,
  monUsd: 0.0079,
  minDeposit6: 10_000_000n,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
  addLoss6,
});

d("adding to a losing MON long, real account state on a fork", () => {
  beforeAll(async () => {
    await rpc("anvil_impersonateAccount", [USER]);
    await rpc("anvil_setBalance", [USER, "0x56BC75E2D63100000"]);
    await snapshot();
  });
  afterAll(() => {
    console.log("\nadd-loss fork results\n" + rows.join("\n"));
  });

  it("reads the real account: a long far under water with about $20 free", async () => {
    const s = await freeAndPosition();
    expect(s.lots).toBeGreaterThan(0n);
    expect(s.entryUsd).toBeGreaterThan(s.markUsd);
    expect(s.free6).toBeGreaterThan(0n);
    rows.push(
      `real state: free $${Number(s.free6) / 1e6}, ${s.lots} MON long, entry $${s.entryUsd}, mark $${s.markUsd}`,
    );
  });

  it("the plan the screen used to offer, $19.72, is refused by the real exchange", async () => {
    await reset();
    const s = await freeAndPosition();
    const oldPlan = planOneClick(
      {
        walletMonWei: 3_691n * WEI,
        walletAusd6: 0n,
        perplAusd6: s.free6,
      },
      cond(0n),
    );
    if (!oldPlan.ok) throw new Error("old planner offers a plan");
    const lots = oldPlan.orderNotional6 / BigInt(Math.round(s.markUsd * 1e6));
    expect(await sendAdd(lots, s.markUsd)).toBe(false);
    rows.push(
      `old plan: Invest $${Number(oldPlan.orderNotional6) / 1e6} (${lots} lots) -> exchange refused`,
    );
  });

  it("the real state is blocked before the press, with numbers", async () => {
    await reset();
    const s = await freeAndPosition();
    const view: PositionView = {
      pid: 1,
      market: "MON",
      side: "long",
      size: Number(s.lots),
      scaled: true,
      leverageX: 1,
      entryUsd: s.entryUsd,
    };
    const loss6 = addLoss6For([view], "MON", "long", {
      markUsd: s.markUsd,
      askUsd: s.markUsd * 1.005,
    })!;
    const plan = planOneClick(
      { walletMonWei: 3_691n * WEI, walletAusd6: 0n, perplAusd6: s.free6 },
      cond(loss6),
    );
    expect(plan.ok).toBe(false);
    if (plan.ok || plan.reason !== "add_loss" || !plan.addLoss)
      throw new Error("add_loss");
    rows.push(
      `new plan: blocked add_loss, free $${Number(plan.addLoss.free6) / 1e6}, loss $${Number(plan.addLoss.loss6) / 1e6}, room $${Number(plan.addLoss.maxAdd6) / 1e6}, needs $${Number(plan.addLoss.needFree6) / 1e6} free`,
    );
  });

  // With more collateral at Perpl (a bigger share of MON deposited), the screen
  // may offer a trade. Whatever it offers, the exchange must take, and what it
  // blocks must really be more than the exchange would take.
  for (const extra of [0n, 5_000_000n, 10_000_000n, 15_000_000n, 25_000_000n]) {
    it(`+$${Number(extra) / 1e6} collateral: offered size is accepted on chain`, async () => {
      await reset();
      await topUp(extra);
      const s = await freeAndPosition();
      const view: PositionView = {
        pid: 1,
        market: "MON",
        side: "long",
        size: Number(s.lots),
        scaled: true,
        leverageX: 1,
        entryUsd: s.entryUsd,
      };
      const loss6 = addLoss6For([view], "MON", "long", {
        markUsd: s.markUsd,
        askUsd: s.markUsd * 1.005,
      })!;
      const plan = planOneClick(
        { walletMonWei: 3_691n * WEI, walletAusd6: 0n, perplAusd6: s.free6 },
        cond(loss6),
      );
      const markE6 = BigInt(Math.round(s.markUsd * 1e6));
      const chainMax = await chainMaxLots(s.markUsd);
      const chainMaxUsd = Number(chainMax * markE6) / 1e6;
      if (plan.ok) {
        const lots = plan.orderNotional6 / markE6;
        expect(lots).toBeLessThanOrEqual(chainMax);
        expect(await sendAdd(lots, s.markUsd)).toBe(true);
        rows.push(
          `free $${Number(s.free6) / 1e6}: offers $${Number(plan.orderNotional6) / 1e6} (${lots} lots), exchange max ${chainMax} lots ($${chainMaxUsd.toFixed(2)}) -> accepted`,
        );
      } else {
        if (plan.reason !== "add_loss" || !plan.addLoss)
          throw new Error("add_loss");
        // Blocking is never looser than the exchange.
        expect(Number(plan.addLoss.maxAdd6) / 1e6).toBeLessThanOrEqual(
          chainMaxUsd + 0.01,
        );
        rows.push(
          `free $${Number(s.free6) / 1e6}: blocked (room $${Number(plan.addLoss.maxAdd6) / 1e6}), exchange max would be $${chainMaxUsd.toFixed(2)}`,
        );
      }
    });
  }
});

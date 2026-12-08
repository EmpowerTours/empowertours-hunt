import { beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
} from "viem";
import { PERPL_EXCHANGE_ADDRESS } from "@/lib/cota/deposit";
import { buildCards } from "@/lib/cota/position-card";
import {
  POSITION_ABI,
  readChainPosition,
} from "@/lib/cota/venue/position-chain";
import type { PositionView } from "@/lib/cota/venue/position-view";

// Fork test for the position card, on the real account state.
//
// Account 5273 (wallet 0xE2ab…8395) on a local anvil fork of Monad mainnet.
// Reads the real MON long through the same reader the screen uses, builds the
// card, and asks the real exchange what an order AGAINST the position does, so
// the copy that says "reduces or closes it, a bigger one flips it" is checked
// rather than assumed. Impersonation is on the FORK ONLY.
//
//   anvil --fork-url https://rpc.monad.xyz --chain-id 143 --port 8549 &
//   FORK_RPC_URL=http://127.0.0.1:8549 \
//     npx vitest run --config vitest.fork.config.ts tests/fork/position-card.fork.test.ts
//
// Start anvil fresh: the exchange refuses a mark older than 60 s and a fork
// cannot refresh it, so each send is stamped just after the fork head.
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
const ACCOUNT = 5273;
const MON_PERP = 10;

const ORDER_ABI = parseAbi([
  "function execOrder((uint256 orderDescId,uint256 perpId,uint8 orderType,uint256 orderId,uint256 pricePNS,uint256 lotLNS,uint256 expiryBlock,bool postOnly,bool fillOrKill,bool immediateOrCancel,uint256 maxMatches,uint256 leverageHdths,uint256 lastExecutionBlock,uint256 amountCNS,uint256 maxNegPnlCollatBPS) orderDesc)",
]);

let base = "";
let headTs = 0n;
let headBn = 0n;

async function snapshot() {
  base = (await rpc("evm_snapshot")) as string;
  const b = await pub.getBlock();
  headTs = b.timestamp;
  headBn = b.number;
}
async function reset() {
  await rpc("evm_revert", [base]);
  await snapshot();
}

type Held = { lots: bigint; type: number };
async function held(): Promise<Held> {
  const [pos] = (await pub.readContract({
    address: PERPL_EXCHANGE_ADDRESS,
    abi: POSITION_ABI,
    functionName: "getPositionV2",
    args: [BigInt(MON_PERP), BigInt(ACCOUNT)],
  })) as readonly [{ lotLNS: bigint; positionType: number }, bigint, boolean];
  return { lots: pos.lotLNS, type: pos.positionType };
}

/** OpenShort (orderType 1) of `lots`, IOC, priced 3% under the mark. */
async function openShort(lots: bigint, markUsd: number): Promise<boolean> {
  await rpc("evm_setNextBlockTimestamp", [Number(headTs) + 1]);
  try {
    const hash = await wallet.writeContract({
      account: USER,
      address: PERPL_EXCHANGE_ADDRESS,
      abi: ORDER_ABI,
      functionName: "execOrder",
      args: [
        {
          orderDescId: 778n,
          perpId: BigInt(MON_PERP),
          orderType: 1,
          orderId: 0n,
          pricePNS: BigInt(Math.floor(markUsd * 1e6 * 0.97)),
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
    return (await pub.waitForTransactionReceipt({ hash })).status === "success";
  } catch {
    return false;
  }
}

d("position card, real account state on a fork", () => {
  beforeAll(async () => {
    await rpc("anvil_impersonateAccount", [USER]);
    await rpc("anvil_setBalance", [USER, "0x56BC75E2D63100000"]);
    await snapshot();
  });

  it("reads the real long and builds the card from the exchange's figures", async () => {
    const p = await readChainPosition(pub as never, MON_PERP, ACCOUNT, 6);
    if (!p) throw new Error("expected the real position");
    expect(p.lots).toBe(1680);
    expect(p.entryUsd).toBe(0.019329);
    expect(p.markUsd).not.toBeNull();
    const view: PositionView = {
      pid: 1,
      market: "MON",
      side: "long",
      size: 1680,
      scaled: true,
      leverageX: 1,
      entryUsd: 0.019329,
    };
    const [c] = buildCards([view], "MON", p.markUsd, p);
    expect(c.pnlUsd).toBe(p.pnlUsd);
    expect(c.pnlUsd!).toBeLessThan(0);
    expect(c.equityUsd).toBeCloseTo(p.depositUsd + p.pnlUsd, 6);
    // The price part of the PnL matches size x (mark - entry), funding aside.
    expect(p.pnlUsd - p.fundingUsd).toBeCloseTo(
      (p.markUsd! - p.entryUsd) * p.lots,
      2,
    );
    // Equity vs what the position is worth now decides the liquidation line.
    expect(c.noLiquidation).toBe(c.equityUsd! > 1680 * p.markUsd!);
    console.log(
      `\nreal card: long ${c.size} entry $${c.entryUsd} mark $${c.markUsd}, pnl $${c.pnlUsd!.toFixed(2)} (${c.pnlPct!.toFixed(1)}%), collateral $${c.collateralUsd!.toFixed(2)}, equity $${c.equityUsd!.toFixed(2)}, noLiquidation=${c.noLiquidation}`,
    );
  });

  // The copy says: against the position, Perpl reduces or closes it, and a
  // bigger order flips it. Never a second position beside it.
  it("a short smaller than the long reduces it", async () => {
    await reset();
    const mark = (await readChainPosition(pub as never, MON_PERP, ACCOUNT, 6))!
      .markUsd!;
    expect(await openShort(100n, mark)).toBe(true);
    const h = await held();
    expect(h.lots).toBe(1580n);
    expect(h.type).toBe(0); // still the long
  });

  it("a short the size of the long closes it", async () => {
    await reset();
    const mark = (await readChainPosition(pub as never, MON_PERP, ACCOUNT, 6))!
      .markUsd!;
    expect(await openShort(1680n, mark)).toBe(true);
    expect((await held()).lots).toBe(0n);
  });

  it("a bigger short closes it and leaves a short for the rest", async () => {
    await reset();
    const mark = (await readChainPosition(pub as never, MON_PERP, ACCOUNT, 6))!
      .markUsd!;
    expect(await openShort(2500n, mark)).toBe(true);
    const h = await held();
    expect(h.lots).toBe(820n);
    expect(h.type).toBe(1); // now a short
  });
});

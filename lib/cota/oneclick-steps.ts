// ---------------------------------------------------------------------------
// The four steps, as functions one press can run.
//
// Each wraps work that already existed and was reachable only from its own
// screen: swapMonToAusd from /cota/swap, fundPerpl from /cota/deposit,
// signAndAnchorCota from /cota, and the trade POST from /cota/trade. Nothing
// here reimplements any of them — a second implementation of a money path is
// how two screens end up disagreeing about what a hunter owns.
//
// ONE PASSKEY UNLOCK COVERS ALL FOUR. The account is a viem LocalAccount
// derived from the passkey PRF, so it signs every transaction without prompting
// again. That is the whole reason one press can be one press.
//
// The digest has to travel from the leash step to the trade step, which is why
// this is a factory over a shared `carry` object rather than four free
// functions: the trade cannot name the leash that authorises it until the leash
// exists, and a hunter who already had a live leash passes its digest in.
// ---------------------------------------------------------------------------

import type { LocalAccount } from "viem";
import { swapMonToAusd } from "./ausd-route";
import { AUSD_ABI, AUSD_ADDRESS, DepositNotSent, fundPerpl } from "./deposit";
import { SWAP_SLIPPAGE_BPS } from "./route-plan";
import {
  clearPending,
  writePending,
  type PendingDeposit,
} from "./pending-deposit";
import { splitAusd } from "./savings";
import { publicClient } from "./swap";
import { signAndAnchorCota } from "./sign";
import { newBrowserNonce } from "./sign";
import { cotaDigest, type CotaMessage } from "./typedData";
import { orderNotionalAfterDeposit, type Plan, type Step } from "./oneclick";
import type { Runners } from "./oneclick-run";

/** The leash a one-click press signs when the hunter has none. */
export interface Ceilings {
  venue: CotaMessage["venue"];
  markets: readonly string[];
  maxNotionalUsdE6: bigint;
  maxLeverageX100: bigint;
  maxDailyLossUsdE6: bigint;
  maxTradesPerDay: number;
  durationSeconds: bigint;
}

export interface Carry {
  /** The leash that will authorise the trade. Set by the leash step. */
  digest: string | null;
  /** True when leg 1 of the swap really crossed Kuru's book. */
  wentThroughOrderBook: boolean | null;
  /**
   * AUSD (6dp) the swap added to the wallet: the balance AFTER minus the balance
   * BEFORE, never the absolute balance, which also holds the savings. Set by
   * the swap step.
   */
  receivedAusd6?: bigint;
  /**
   * The Perpl share (6dp) of THIS swap's AUSD: what the deposit step may use,
   * and nothing more. Set by the swap step.
   */
  perplPart6?: bigint;
  /** AUSD (6dp) the deposit step really posted. Set by the deposit step. */
  depositedAusd6?: bigint;
}

/**
 * What the deposit step may deposit: the Perpl share of the swap that just ran,
 * or, on a retry, of the swap the pending record names. Never the wallet's
 * balance: the savings (and anything held before) stay put.
 */
function perplPart(carry: Carry, pending: PendingDeposit | null): bigint {
  const part =
    carry.perplPart6 ??
    (pending === null ? undefined : BigInt(pending.perplAusd6));
  if (part === undefined || part <= 0n) {
    throw new DepositNotSent(
      "The swap's AUSD could not be measured, so nothing was deposited.",
      "unmeasured",
    );
  }
  return part;
}

/** Thrown before the swap is sent: nothing has moved. */
function notStarted(message: string): Error {
  return Object.assign(new Error(message), { nothingSent: true });
}

async function readAusd(owner: `0x${string}`): Promise<bigint> {
  return (await publicClient().readContract({
    address: AUSD_ADDRESS,
    abi: AUSD_ABI,
    functionName: "balanceOf",
    args: [owner],
  })) as bigint;
}

export function buildRunners(args: {
  account: LocalAccount;
  plan: Plan;
  ceilings: Ceilings;
  market: string;
  side: "long" | "short";
  notionalUsd: number;
  leverageX: number;
  carry: Carry;
  /** The least AUSD the hunter was shown for the swap; see route-plan.ts. */
  swapMinAusd6?: bigint;
  /** Smallest order Perpl fills; a shrunken order under it is not sent. */
  minOrder6?: bigint;
  /**
   * The savings setting the screen is on NOW. A plan built for another value is
   * refused before the swap is sent (a press must never run a stale plan).
   */
  expectSavingsBps?: bigint;
  /**
   * A swap that already landed whose deposit did not. The deposit step then
   * deposits that record's Perpl share and nothing else; the plan has no swap.
   */
  pending?: PendingDeposit | null;
  onStep?: (step: Step, detail?: string) => void;
}): Runners {
  const { account, plan, ceilings, carry } = args;
  const note = args.onStep ?? (() => {});
  const pending = args.pending ?? null;
  const recordDeposit = (amount6: bigint) => {
    carry.depositedAusd6 = amount6;
  };

  return {
    swap: async () => {
      note("swap");
      if (
        args.expectSavingsBps !== undefined &&
        args.expectSavingsBps !== plan.savingsBps
      ) {
        throw notStarted(
          "The savings setting changed after this was quoted. Nothing was sent; wait for the new quote.",
        );
      }
      // The Uniswap v4 pool or our desk, whichever pays more — the same choice
      // /cota/swap makes (ausd-route.ts). Either is one atomic transaction: it
      // pays at least its floor or reverts, so a failure never strands USDC.
      //
      // The wallet may already hold savings from earlier presses, so what this
      // swap delivered is the balance delta, read either side of it.
      let before: bigint;
      try {
        before = await readAusd(account.address);
      } catch {
        throw notStarted("Could not read your AUSD balance before the swap.");
      }
      const r = await swapMonToAusd(account, plan.swapMonWei, undefined, {
        slippageBps: SWAP_SLIPPAGE_BPS,
        minAusdOut: args.swapMinAusd6,
      });
      carry.wentThroughOrderBook = false;
      // A failed read here must not fail the swap step: the swap has happened.
      let received: bigint | undefined;
      try {
        const after = await readAusd(account.address);
        received = after > before ? after - before : undefined;
      } catch {
        received = undefined;
      }
      carry.receivedAusd6 = received;
      // The Perpl share of what arrived. If that could not be measured, the
      // share the swap's own minimum guaranteed (the swap was held to it), which
      // can only be less than the real share, never more. With neither, there is
      // no safe amount and the deposit will refuse.
      const perpl6 =
        received !== undefined
          ? splitAusd(received, plan.savingsBps).deposit6
          : args.swapMinAusd6 !== undefined
            ? splitAusd(args.swapMinAusd6, plan.savingsBps).deposit6
            : undefined;
      carry.perplPart6 = perpl6;
      // Written BEFORE the deposit: if it fails, or the tab closes, a retry
      // deposits this share and does not swap again.
      if (perpl6 !== undefined && perpl6 > 0n) {
        writePending(account.address, {
          v: 1,
          swapTxHash: r.hash,
          perplAusd6: perpl6.toString(),
          savingsAusd6: (received !== undefined
            ? received - perpl6
            : 0n
          ).toString(),
          createdAt: Date.now(),
        });
      }
      return r.hash;
    },

    deposit: async () => {
      note("deposit");
      const amount6 = perplPart(carry, pending);
      const r = await fundPerpl(account, amount6);
      recordDeposit(r.amount6dp);
      // Landed: the record has done its job.
      clearPending(account.address);
      return r.txHash;
    },

    leash: async () => {
      note("leash");
      // Clock and nonce read HERE, not earlier: clientTs has to be inside the
      // skew window at the moment of signing, and a swap that took two minutes
      // would otherwise push a message prepared up front outside it.
      const now = BigInt(Math.floor(Date.now() / 1000));
      const message: CotaMessage = {
        venue: ceilings.venue,
        markets: ceilings.markets,
        maxNotionalUsdE6: ceilings.maxNotionalUsdE6,
        maxLeverageX100: ceilings.maxLeverageX100,
        maxDailyLossUsdE6: ceilings.maxDailyLossUsdE6,
        maxTradesPerDay: ceilings.maxTradesPerDay,
        notBefore: now,
        notAfter: now + ceilings.durationSeconds,
        clientTs: now,
        nonce: newBrowserNonce(),
      };
      const signed = await signAndAnchorCota(message);
      const res = await fetch("/api/cota", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          venue: message.venue,
          markets: message.markets,
          maxNotionalUsdE6: message.maxNotionalUsdE6.toString(),
          maxLeverageX100: message.maxLeverageX100.toString(),
          maxDailyLossUsdE6: message.maxDailyLossUsdE6.toString(),
          maxTradesPerDay: message.maxTradesPerDay,
          notBefore: message.notBefore.toString(),
          notAfter: message.notAfter.toString(),
          clientTs: message.clientTs.toString(),
          nonce: message.nonce,
          signature: signed.signature,
          ...(signed.anchorTxHash ? { anchorTxHash: signed.anchorTxHash } : {}),
        }),
      });
      const body = (await res.json()) as {
        cota?: { digest: string };
        error?: string;
      };
      if (!res.ok || !body.cota?.digest) {
        throw new Error(body.error ?? "the leash was not accepted");
      }
      // The server's digest, not the one computed here. They should agree, and
      // if they ever do not it is the server's that the enforcer will check an
      // order against, so trading under ours would be trading under a leash
      // nothing enforces.
      carry.digest = body.cota.digest;
      void cotaDigest;
      return signed.anchorTxHash ?? body.cota.digest;
    },

    trade: async () => {
      note("trade");
      if (!carry.digest) {
        throw new Error("no leash to trade under");
      }
      // Size the order for the collateral that actually arrived. When the
      // deposit landed short the plan's figure would be refused for margin.
      const notional6 =
        carry.depositedAusd6 === undefined
          ? null
          : orderNotionalAfterDeposit(plan, carry.depositedAusd6);
      if (notional6 !== null && args.minOrder6 && notional6 < args.minOrder6) {
        throw new Error(
          "The deposit landed short, so the order would be under Perpl's minimum. Your collateral is safe at Perpl; nothing was traded.",
        );
      }
      const res = await fetch("/api/cota/trade", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          digest: carry.digest,
          market: args.market,
          side: args.side,
          targetNotionalUsd:
            notional6 !== null && notional6 < plan.orderNotional6
              ? Number(notional6) / 1e6
              : args.notionalUsd,
          leverageX: args.leverageX,
        }),
      });
      const body = (await res.json()) as {
        allowed?: boolean;
        accepted?: boolean;
        filled?: boolean;
        reason?: string;
        detail?: string;
        error?: string;
        venue?: {
          statusName?: string;
          reasonName?: string;
          failureName?: string | null;
          terminal?: boolean;
          expectsFill?: boolean;
        } | null;
      };
      // allowed === false is the LEASH refusing, which is the product working,
      // not an outage. It still stops the run, and it still has to say so in
      // the hunter's words rather than as a silent no-op.
      if (!res.ok || body.allowed === false || body.accepted === false) {
        throw new Error(
          body.detail ?? body.reason ?? body.error ?? "the order was refused",
        );
      }
      return tradeOutcome(body);
    },
  };
}

/**
 * Did the order actually open a position? Accepted is NOT enough.
 *
 * The gateway accepting an order only means it was taken. On 2026-10-31 a
 * one-click run reported "your trade is open" for an order Perpl had already
 * terminally refused (status Failed, reason TakerOrderSettlementFailed, 0 of
 * 1,344 filled) — the step returned "placed" on `accepted` alone, and the
 * hunter went looking for a position that did not exist.
 *
 * Done only when the venue filled it or said size changed hands. A refusal
 * names the venue's reason. An order neither filled nor refused yet is not
 * claimed as open either: the run stops and says it is still pending.
 */
export function tradeOutcome(body: {
  filled?: boolean;
  venue?: {
    statusName?: string;
    reasonName?: string;
    failureName?: string | null;
    terminal?: boolean;
    expectsFill?: boolean;
  } | null;
}): string {
  const v = body.venue ?? null;
  if (body.filled === true || v?.expectsFill === true) return "filled";
  if (v?.terminal) {
    throw new Error(
      `Perpl refused the order (${v.statusName ?? "failed"}: ${v.reasonName ?? "no reason given"}${v.failureName ? ` — ${v.failureName}` : ""}). No position was opened.`,
    );
  }
  throw new Error(
    "Perpl accepted the order but has not filled it yet, so no position is open. Check Results in a minute.",
  );
}

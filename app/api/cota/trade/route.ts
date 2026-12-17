import { addCapUsd } from "@/lib/cota/add-loss";
import {
  addLossUsd,
  describePositions,
  opensAgainst,
} from "@/lib/cota/venue/position-view";
import type { OpenPositionFrame } from "@/lib/cota/venue/frames";
import { NextResponse } from "next/server";
import { PERPL_CLOSED_TO_NEW_ORDERS } from "@/lib/cota/sunset";
import { venueClosedResponse } from "@/lib/cota/sunset-response";
import { postOnlyResponse } from "@/lib/cota/post-only";
import { z } from "zod";
import { AuthError, requirePlayer } from "@/lib/auth";
import { prisma } from "@/lib/db/prisma";
import { loadPerpKey } from "@/lib/cota/keystore";
import { executableMarket, planOpen } from "@/lib/cota/order";
import { placeOrder } from "@/lib/cota/venue/client";
import { realMoneyAllowed, realMoneyClosedBody } from "@/lib/cota/real-money";
import { readMark } from "@/lib/cota/venue/market-data";
import type { AccountSnapshot } from "@/lib/cota/venue/frames";
import {
  venuePreflight,
  VENUE_REFUSAL_DETAIL,
} from "@/lib/cota/venue/preflight";
import { venueConfirmedFill, venueRefusedOrder } from "@/lib/cota/venue/frames";
import { type MarkedMarket } from "@/lib/cota/venue/account-state";
import { readDayState } from "@/lib/cota/day-state";
import type { Unexplained } from "@/lib/cota/venue/adopt";
import {
  recordFill,
  recordPlacedOrder,
  fillToLedgerFill,
  directionOfOrderType,
  newAgentOrderId,
} from "@/lib/cota/ledger";
import { boundFromRow } from "@/lib/cota/bound";
import { liveLeashWhere } from "@/lib/cota/active-leash";
import { explainDenial } from "@/lib/cota/enforce";

// ---------------------------------------------------------------------------
// POST /api/cota/trade — place one bounded order for the signed-in hunter.
//
// Flow: load the active Cota → load the server-held trading key → read the mark
// → READ THE LIVE DAY-STATE (open notional from the venue snapshot, loss from
// the fills ledger) → plan+GATE the order (enforce.ts) → and ONLY if the leash
// allows it, place it on the venue, then record the fill. The gate runs before
// the transport; there is no path that reaches placeOrder without passing mayOpen.
//
// Before the gate runs at all there is a VENUE preflight: an account with
// forwarding disabled (`fw:false`) cannot execute any order, so the route says
// so rather than sending one that the gateway accepts and the chain drops.
//
// The aggregate bounds (open-notional ceiling, daily-loss stop) ARE enforced:
// buildAggregateState reads real positions + the fill ledger, and if loss can't
// be vouched for (the venue holds size we have no fills for) toDayState returns
// null and this route REFUSES — it never trades on a loss it can't verify, and
// never substitutes a zeroed day-state. See lib/cota/venue/aggregate.ts.
// ---------------------------------------------------------------------------

const BUILDER_FEE_BPS = 2; // matches the proven builder-9 fill

const Input = z.object({
  digest: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .optional(),
  market: z.string().min(1).max(32),
  side: z.enum(["long", "short"]),
  targetNotionalUsd: z.number().positive().finite(),
  leverageX: z.number().positive().finite(),
});

export async function POST(req: Request) {
  try {
    const player = await requirePlayer(req);
    if (!realMoneyAllowed(player.walletAddress)) {
      return NextResponse.json(realMoneyClosedBody(), { status: 403 });
    }
    // Signed in and allowed, and still no: Perpl is closing (lib/cota/sunset.ts).
    if (PERPL_CLOSED_TO_NEW_ORDERS) return venueClosedResponse();
    const parsed = Input.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "bad request" }, { status: 400 });
    }
    const { digest, side, leverageX } = parsed.data;
    let { targetNotionalUsd } = parsed.data;
    const symbol = parsed.data.market.toUpperCase();

    const market = executableMarket(symbol);
    if (!market) {
      return NextResponse.json(
        { error: `market ${symbol} is not supported yet` },
        { status: 400 },
      );
    }

    const cota = digest
      ? await prisma.cota.findFirst({
          where: { digest, playerId: player.id, revokedAt: null },
        })
      : await prisma.cota.findFirst({
          // The rule lives in lib/cota/active-leash.ts, with the client-side
          // predicate beside it and a test holding the two to the same answer.
          where: liveLeashWhere(player.id),
          orderBy: { createdAt: "desc" },
        });
    if (!cota) {
      return NextResponse.json(
        { error: "no active leash — sign a Cota first" },
        { status: 409 },
      );
    }

    const cred = await loadPerpKey(player.id);
    if (!cred) {
      return NextResponse.json(
        { error: "no trading key — authorize one first" },
        { status: 409 },
      );
    }

    const markUsd = await readMark(market.id, market.priceDecimals);

    // Read the LIVE day-state: open notional from the venue's own position
    // snapshot, loss from our fill ledger. If this read fails, we cannot verify
    // the aggregate bounds, so we refuse rather than trade blind.
    //
    // readDayState may repair one thing on its own: a fill this agent's own
    // accepted order produced that the placing socket closed before seeing. That
    // is bookkeeping on an order the leash already gated. Anything else it holds
    // back as `unexplained`, and the refusal below routes the hunter to an
    // explicit reconcile rather than adopting a trade the agent never made.
    let dayState;
    let venueAccount: AccountSnapshot | null = null;
    let unexplained: Unexplained[] = [];
    let venuePositions: OpenPositionFrame[] = [];
    try {
      const marks = new Map<number, MarkedMarket>([
        [market.id, { market, markUsd }],
      ]);
      const read = await readDayState({
        playerId: player.id,
        account: cred.account,
        apiKey: cred.apiKey,
        secretHex: cred.secretHex,
        marks,
        nowMs: Date.now(),
      });
      dayState = read.dayState;
      venueAccount = read.venueAccount;
      unexplained = read.unexplained;
      venuePositions = read.venuePositions;
    } catch (e) {
      console.error("[cota/trade] day-state read failed", e);
      return NextResponse.json({
        allowed: false,
        reason: "state_unavailable",
        detail:
          "could not read the account's live positions to verify the open-notional and daily-loss limits; refusing",
        markUsd,
      });
    }

    // Venue preflight. Every reason the venue will refuse to fill, asked before
    // anything is sent, because all of them present identically: the gateway
    // acks with code 0, the chain does nothing, and the hunter reads "Accepted
    // (not filled yet)" forever. Three separate bugs have come out of this one
    // frame; venuePreflight is the single place that reads it. A null account is
    // not a refusal — see the note there.
    const venueRefusal = venuePreflight(venueAccount);
    if (venueRefusal) {
      return NextResponse.json({
        allowed: false,
        reason: venueRefusal,
        detail: VENUE_REFUSAL_DETAIL[venueRefusal],
        accountId: venueAccount?.accountId,
        markUsd,
      });
    }

    // Adding to an open position is allowed; trading against it is not.
    const positions = describePositions(venuePositions);
    if (opensAgainst(positions, market.symbol, side)) {
      return NextResponse.json({
        allowed: false,
        reason: "position_open",
        detail:
          "the account holds a position on the other side of this market; close it before opening the opposite way",
        positions,
        markUsd,
      });
    }

    // An add to a losing position must also collateralize that loss out of
    // free balance (InsufficientCollateralIncrease, fr 2, 2026-11-02, when a
    // $25.35 add met $26.00 free and a $2.43 loss). Shrink the order to what
    // is left after the loss, with 10% + $0.25 for funding and fees.
    const addLoss = addLossUsd(positions, market.symbol, side, markUsd);
    if (addLoss === null) {
      return NextResponse.json({
        allowed: false,
        reason: "state_unavailable",
        detail:
          "could not price the position this order would add to, so the collateral it needs is unknown; refusing",
        positions,
        markUsd,
      });
    }
    if (addLoss > 0 && venueAccount) {
      const freeUsd = (venueAccount.balance - venueAccount.locked) / 1e6;
      const capUsd = addCapUsd(freeUsd, addLoss, leverageX);
      if (capUsd <= 0) {
        return NextResponse.json({
          allowed: false,
          reason: "no_collateral",
          detail: `free balance $${freeUsd.toFixed(2)} does not cover the $${addLoss.toFixed(2)} loss an add must collateralize`,
          positions,
          markUsd,
        });
      }
      targetNotionalUsd = Math.min(targetNotionalUsd, capUsd);
    }

    // Null means loss could not be vouched for (the venue holds size we have no
    // fills for). Fail closed — never trade on a loss we can't verify.
    if (dayState === null) {
      return NextResponse.json({
        allowed: false,
        reason: "loss_unverifiable",
        detail:
          "the account holds positions this agent has no fill history for, so the daily-loss limit cannot be verified; refusing until reconciled",
        // What the hunter can act on: each entry is size the venue holds that
        // nothing in the ledger accounts for. `reconcilable` says whether
        // adopting it is even possible — a position the venue prices can be
        // adopted at that price, one it doesn't cannot be adopted at all.
        unexplained,
        // Offer the button for anything the hunter path can actually fix. A
        // close attributable to one of our orders is now priceable from the
        // venue's realised total, so "ledger_holds_more" is no longer a dead
        // end — but a liquidation with nothing behind it still is.
        reconcilable:
          unexplained.length > 0 &&
          unexplained.every(
            (u) =>
              u.reason === "no_pending_order" ||
              u.reason === "ledger_holds_more",
          ),
        markUsd,
      });
    }

    const plan = planOpen({
      bound: boundFromRow(cota),
      state: dayState,
      market,
      side,
      targetNotionalUsd,
      markPriceUsd: markUsd,
      leverageX,
      nowSeconds: BigInt(Math.floor(Date.now() / 1000)),
    });

    // The gate is the chokepoint: a rejected plan never reaches the venue.
    if (!plan.decision.ok) {
      return NextResponse.json({
        allowed: false,
        reason: plan.decision.reason,
        detail: explainDenial(plan.decision.reason),
        markUsd,
      });
    }
    if (plan.sizeUnits <= 0) {
      return NextResponse.json({
        allowed: false,
        reason: "size_zero",
        detail: "target is too small for one unit at the current price",
        markUsd,
      });
    }

    // One id for this order, minted here and used on BOTH the fill row and the
    // pending-order row, so an order that is adopted later counts as the same
    // single order it always was. See newAgentOrderId for why the venue's own rq
    // cannot serve.
    const agentOrderId = newAgentOrderId();

    const result = await placeOrder({
      ownerWallet: player.walletAddress,
      apiKey: cred.apiKey,
      secretHex: cred.secretHex,
      market,
      orderType: plan.orderType,
      sizeUnits: plan.sizeUnits,
      leverageX,
      feeBps: BUILDER_FEE_BPS,
      // Wait for the venue's verdict, not just its ack. At the default 6 s a
      // one-click order on 2026-11-01 came back with no mt 24 at all, so neither
      // a fill nor Perpl's failure reason (`fr`) reached the hunter. A verdict
      // that arrives sooner still ends the wait at once (client.ts).
      fillWaitMs: 25_000,
      timeoutMs: 35_000,
      // Let an add to a losing position through. Left to the market default
      // (300 bps), Perpl refused every add once the MON long was past ~3% down:
      // TakerOrderSettlementFailed / ExceedsMaxNegPnlCollat (fr 8), 2026-11-02.
      // 10_000 bps = up to the whole of the position's collateral. Size, loss
      // and leverage stay bounded by the leash gate above, not by this.
      maxNegPnlBps: 10_000,
    });

    // Record the fill so the NEXT trade's loss read reconciles. A failure here
    // is self-protecting: a missing row means the next reconcile mismatches and
    // the route fails closed, rather than under-reporting loss.
    if (result.filled && result.fill) {
      try {
        await recordFill(
          player.id,
          cred.account,
          fillToLedgerFill(
            result.fill,
            market,
            plan.orderType,
            Date.now(),
            agentOrderId,
            markUsd,
          ),
        );
      } catch (e) {
        console.error("[cota/trade] fill record failed", e);
      }
    } else if (result.accepted && !venueRefusedOrder(result.update)) {
      // Accepted, not filled, and the venue has NOT refused it — the chain fills
      // after the gateway acks and this socket is already closing. A row is only
      // written when a fill might still arrive: an order the venue terminally
      // refused (OrderDescIdTooLow, OrderForwardingNotAllowed, AccountFrozen)
      // has nothing pending, and a row for it is a phantom that counts against
      // the trades-per-day ceiling and lingers as something that could "explain"
      // a position it never opened. Account 5273 accumulated eight of those in
      // one evening. Silence is not refusal, so an order with no verdict yet
      // still gets its row.
      //
      // Without this row the fill that lands in a moment is invisible to the
      // ledger forever, and every later order refuses
      // (account 5273, 2026-09-14: 214 MON open, ledger empty). With it, the
      // next read adopts the fill at the venue's own entry price.
      try {
        await recordPlacedOrder(player.id, cred.account, {
          marketId: market.id,
          direction: directionOfOrderType(plan.orderType),
          sizeUnits: plan.sizeUnits,
          orderId: agentOrderId,
          // Record the venue's own verdict now, while we have it. An order it
          // says TRADED stays adoptable however long it takes us to read the
          // account again; without this the row expires on the age cap and a
          // hunter who comes back half an hour later is sent to a manual
          // reconcile for a fill the venue confirmed at the time.
          venueConfirmedFill: venueConfirmedFill(result.update),
          venueStatus: result.update?.statusName ?? null,
        });
      } catch (e) {
        console.error("[cota/trade] pending order record failed", e);
      }
    }

    // The venue's verdict, logged whenever it did NOT fill. This is the line
    // that names what three evenings were spent guessing at: an order the
    // gateway accepts and the chain refuses arrives here as a status and a
    // reason (OrderDescIdTooLow, OrderForwardingNotAllowed, CrossesBook,
    // AmountExceedsAvailableBalance...). Log it even when the response carries
    // it, because the hunter reporting "accepted, not filled yet" is usually not
    // reading a JSON body.
    if (!result.filled) {
      console.log(
        "[cota/trade] not filled:",
        JSON.stringify({
          agentOrderId,
          accepted: result.accepted,
          code: result.code,
          error: result.error,
          venue: result.update,
          // An OrderDescIdTooLow means nothing without these: the rq we sent
          // and the lfr we derived it from.
          requestId: result.requestId,
          lfr: result.account?.lastRequestId ?? null,
          accountId: result.account?.accountId ?? null,
          fw: result.account?.forwardingAllowed ?? null,
          available: result.account?.available ?? null,
          // What the order was sized from, and what already holds margin on
          // the account. Three TakerOrderSettlementFailed refusals on
          // 2026-10-31 could not be explained without these.
          locked: result.account?.locked ?? null,
          markUsd,
          targetNotionalUsd,
          leverageX,
          positions: describePositions(venuePositions),
        }),
      );
    }

    return NextResponse.json({
      allowed: true,
      accepted: result.accepted,
      filled: result.filled,
      code: result.code,
      error: result.error,
      fill: result.fill,
      /**
       * The venue's own status and reason for this order, or null if it said
       * nothing before we stopped waiting. Null is not "fine" — it means the
       * outcome is still unknown, same as before.
       */
      venue: result.update,
      sizeUnits: plan.sizeUnits,
      notionalUsd: plan.notionalUsd,
      markUsd,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: "sign in first" }, { status: 401 });
    }
    console.error("[cota/trade] failed", err);
    return NextResponse.json({ error: "server error" }, { status: 500 });
  }
}

/**
 * An order is never placed on a GET. Say where the button is.
 */
export function GET(): NextResponse {
  return postOnlyResponse(
    "/api/cota/trade",
    "Place an order from /cota/trade.",
  );
}

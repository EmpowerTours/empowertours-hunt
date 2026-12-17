import { NextResponse } from "next/server";
import { PERPL_CLOSED_TO_NEW_ORDERS } from "@/lib/cota/sunset";
import { venueClosedResponse } from "@/lib/cota/sunset-response";
import { postOnlyResponse } from "@/lib/cota/post-only";
import { z } from "zod";
import { AuthError, requirePlayer } from "@/lib/auth";
import { prisma } from "@/lib/db/prisma";
import { fetchPriceHistory } from "@/lib/cota/price-history";
import {
  proposeOrder,
  ProposerError,
  type MarketSnapshot,
} from "@/lib/cota/propose";
import { MON_MARKET } from "@/lib/cota/order";
import { realMoneyAllowed, realMoneyClosedBody } from "@/lib/cota/real-money";
import { readMark } from "@/lib/cota/venue/market-data";
import { boundFromRow } from "@/lib/cota/bound";
import { type DayState } from "@/lib/cota/enforce";

// ---------------------------------------------------------------------------
// POST /api/cota/propose — Kimi proposes one order within the hunter's leash.
//
// Loads the active Cota, gathers a live mark for each pinned market it names,
// and asks proposeOrder (Kimi + the mayOpen gate) for a suggestion. Kimi has no
// authority: the returned `decision` is the leash's verdict, identical to what
// the trade route enforces. The UI fills its form from `proposal` and shows
// `decision`. A missing key / API error surfaces as 503, never a silent trade.
// ---------------------------------------------------------------------------

const FRESH_DAY: DayState = {
  tradesToday: 0,
  lossTodayUsdE6: 0n,
  openNotionalUsdE6: 0n,
};

const MARKET_PINS: Record<string, { id: number; priceDecimals: number }> = {
  MON: { id: MON_MARKET.id, priceDecimals: MON_MARKET.priceDecimals },
};

const Input = z.object({
  digest: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .optional(),
});

export async function POST(req: Request) {
  try {
    const player = await requirePlayer(req);
    if (!realMoneyAllowed(player.walletAddress)) {
      return NextResponse.json(realMoneyClosedBody(), { status: 403 });
    }
    // Signed in and allowed, and still no: Perpl is closing (lib/cota/sunset.ts).
    if (PERPL_CLOSED_TO_NEW_ORDERS) return venueClosedResponse();
    const parsed = Input.safeParse(await req.json().catch(() => ({})));
    const digest = parsed.success ? parsed.data.digest : undefined;

    const cota = digest
      ? await prisma.cota.findFirst({
          where: { digest, playerId: player.id, revokedAt: null },
        })
      : await prisma.cota.findFirst({
          where: {
            playerId: player.id,
            revokedAt: null,
            markets: { isEmpty: false },
          },
          orderBy: { createdAt: "desc" },
        });
    if (!cota) {
      return NextResponse.json(
        { error: "no active leash — sign a Cota first" },
        { status: 409 },
      );
    }

    // Live mark per named market; an unpinned or unreadable market still goes
    // to Kimi with a 0 price so it can propose on the symbol (the gate is what
    // ultimately binds the proposal).
    const markets: MarketSnapshot[] = [];
    for (const sym of cota.markets) {
      const pin = MARKET_PINS[sym.toUpperCase()];
      let priceUsd = 0;
      if (pin) {
        try {
          priceUsd = await readMark(pin.id, pin.priceDecimals, {
            timeoutMs: 6000,
          });
        } catch {
          priceUsd = 0;
        }
      }
      // Context for the model, never for execution. A market with no history
      // is sent as such rather than silently looking flat.
      const hist = await fetchPriceHistory(sym);
      markets.push({
        market: sym,
        priceUsd,
        ...(hist
          ? {
              recentCloses: hist.closes.map((n) => Number(n.toPrecision(6))),
              historyHours: hist.hours,
              ...(hist.changePct === null
                ? {}
                : { change24hPct: Number(hist.changePct.toFixed(2)) }),
            }
          : {}),
      });
    }

    const result = await proposeOrder({
      bound: boundFromRow(cota),
      state: FRESH_DAY,
      markets,
      nowSeconds: BigInt(Math.floor(Date.now() / 1000)),
    });

    return NextResponse.json({
      proposal: result.proposal,
      decision: result.decision,
    });
  } catch (err) {
    if (err instanceof ProposerError) {
      return NextResponse.json(
        { error: "proposer unavailable", detail: err.message },
        { status: 503 },
      );
    }
    if (err instanceof AuthError) {
      return NextResponse.json({ error: "sign in first" }, { status: 401 });
    }
    console.error("[cota/propose] failed", err);
    return NextResponse.json({ error: "server error" }, { status: 500 });
  }
}

/**
 * A proposal costs an agent call; a GET does not get to spend one.
 */
export function GET(): NextResponse {
  return postOnlyResponse(
    "/api/cota/propose",
    "Ask the agent for a proposal from /cota/trade.",
  );
}

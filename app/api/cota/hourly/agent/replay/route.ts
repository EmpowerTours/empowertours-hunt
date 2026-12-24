import { NextResponse } from "next/server";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { parseCandles, replay } from "@/lib/cota/hourly/agent";
import { RULE } from "@/lib/cota/hourly/mandate";
import { HOUR_MS } from "@/lib/cota/hourly/round";
import { candles5m, COIN } from "@/lib/cota/hourly/venue";

// GET /api/cota/hourly/agent/replay?bps=<target>: what the automatic rule
// would have done on the last 24 hours of BTC prices. Public prices and plain
// arithmetic, shown before a player signs the rule; it places nothing.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

export async function GET(req: Request) {
  try {
    const player = await requirePlayer(req);
    const limit = await checkLimit("hourly", {
      playerId: player.id,
      ip: clientIp(req),
    });
    if (!limit.ok) return json({ error: "slow down" }, 429);
    const bps = Number(new URL(req.url).searchParams.get("bps"));
    if (!(RULE.targetChoicesBps as readonly number[]).includes(bps))
      return json({ error: "bps is not one of the choices" }, 400);
    const end = Date.now();
    // From the top of an hour, so the first candle is one the rule could buy on.
    const start = Math.floor((end - 24 * HOUR_MS) / HOUR_MS) * HOUR_MS;
    const candles = parseCandles(await candles5m(COIN, start, end));
    return json(
      replay(candles, {
        targetBps: bps,
        notionalUsd: RULE.notionalUsd,
        maxTradesPerDay: RULE.maxTradesPerDay,
      }),
    );
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    return json({ error: "the exchange did not answer" }, 502);
  }
}

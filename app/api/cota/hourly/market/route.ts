import { NextResponse } from "next/server";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { btcMid, fillsSince, summarise } from "@/lib/cota/hourly/venue";

// GET /api/cota/hourly/market[?since=<ms>]: the BTC price, and with `since`
// what the caller's own trade opened after that moment has done. Read-only and
// about the caller only, so it needs a session and nothing else.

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
    const since = Number(new URL(req.url).searchParams.get("since"));
    const [btc, trade] = await Promise.all([
      btcMid(),
      since > 0
        ? fillsSince(player.walletAddress, since).then(summarise)
        : Promise.resolve(undefined),
    ]);
    return json({ btc, trade });
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    return json({ error: "the exchange did not answer" }, 502);
  }
}

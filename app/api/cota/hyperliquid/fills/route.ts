import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { AuthError, requirePlayer } from "@/lib/auth";
import {
  accountExplorerUrl,
  parseUserFills,
} from "@/lib/cota/hyperliquid-fills";

// ---------------------------------------------------------------------------
// GET /api/cota/hyperliquid/fills — every trade the signed-in hunter made on
// Hyperliquid, with fees and realised PnL.
//
// Hyperliquid's `userFills` is public per address, so this needs no key and no
// mandate: a hunter whose limit has expired can still see what they did. The
// address is always the session's own, never one passed in, so the route
// cannot be used to look up other accounts through our server.
//
// When Hyperliquid does not answer, this says so (502 `unavailable`) and the
// screen shows an error for this section only; the rest of /cota/history is
// read from our own database and is unaffected.
// ---------------------------------------------------------------------------

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

const INFO_URL = "https://api.hyperliquid.xyz/info";

export async function GET(req: Request) {
  let wallet: string;
  try {
    const player = await requirePlayer(req);
    wallet = player.walletAddress.toLowerCase();
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    console.error("[cota/hyperliquid/fills] auth failed", err);
    return json({ error: "server error" }, 500);
  }

  if (!isAddress(wallet)) return json({ error: "no wallet" }, 400);

  try {
    const res = await fetch(INFO_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "userFills",
        user: wallet,
        aggregateByTime: true,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error("hyperliquid " + res.status);
    const parsed = parseUserFills(await res.json());
    return json({
      wallet,
      accountUrl: accountExplorerUrl(wallet),
      ...parsed,
    });
  } catch (err) {
    console.error(
      "[cota/hyperliquid/fills] feed failed",
      err instanceof Error ? err.message : err,
    );
    return json({ error: "unavailable" }, 502);
  }
}

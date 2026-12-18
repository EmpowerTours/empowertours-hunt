import { NextResponse } from "next/server";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { fetchQuote, FundError, isOrigin } from "@/lib/cota/hourly/fund";
import { hourlyAccess } from "@/lib/cota/hourly/gate";

// POST /api/cota/hourly/fund {origin, amount}: a one-time address that turns
// USDC on another chain into USDC in the caller's own Hyperliquid account.
// Moving money in, so it needs the real-money allowlist and an allowed country.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

export async function POST(req: Request) {
  try {
    const player = await requirePlayer(req);
    if (!player.active || player.suspendedAt)
      return json({ error: "account inactive" }, 403);
    const limit = await checkLimit("hourly", {
      playerId: player.id,
      ip: clientIp(req),
    });
    if (!limit.ok) return json({ error: "slow down" }, 429);
    const access = await hourlyAccess(req, player.walletAddress);
    if (!access.open)
      return json({ error: "closed", reason: access.reason }, 403);
    const body = (await req.json().catch(() => null)) as {
      origin?: unknown;
      amount?: unknown;
    } | null;
    if (!body || !isOrigin(body.origin) || typeof body.amount !== "number")
      return json({ error: "origin and amount are required" }, 400);
    return json(
      await fetchQuote(body.origin, body.amount, player.walletAddress),
    );
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    if (err instanceof FundError) return json({ error: err.message }, 400);
    console.error("[cota/hourly/fund] failed", err);
    return json({ error: "the bridge did not answer; try again" }, 502);
  }
}

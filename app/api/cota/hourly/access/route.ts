import { NextResponse } from "next/server";
import { AuthError, requirePlayer } from "@/lib/auth";
import { hourlyAccess } from "@/lib/cota/hourly/gate";
import { LIMIT, mandateUrl } from "@/lib/cota/hourly/mandate";
import { realMoneyAllowed } from "@/lib/cota/real-money";

// GET /api/cota/hourly/access: whether the signed-in hunter may open trades
// on the hourly board, and why not. A hint for the screen only: every call
// that can open something is checked again on its own route.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };

export async function GET(req: Request) {
  try {
    const player = await requirePlayer(req);
    const access = await hourlyAccess(req, player.walletAddress);
    return NextResponse.json(
      {
        ...access,
        ready: mandateUrl() !== null,
        // Funding with MON is founder-only even when the board is public.
        monFunding: access.open && realMoneyAllowed(player.walletAddress),
        wallet: player.walletAddress,
        limit: LIMIT,
      },
      { headers: noStore },
    );
  } catch (err) {
    if (err instanceof AuthError)
      return NextResponse.json(
        { error: "sign in first" },
        { status: 401, headers: noStore },
      );
    console.error("[cota/hourly/access] failed", err);
    return NextResponse.json(
      { error: "unavailable" },
      { status: 500, headers: noStore },
    );
  }
}

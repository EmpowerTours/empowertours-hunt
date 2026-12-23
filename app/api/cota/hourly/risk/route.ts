import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import {
  closeNow,
  feesPaidOnOpen,
  parseAccount,
  parseBook,
  type Risk,
} from "@/lib/cota/hourly/risk";
import { accountState, orderBook, recentFills } from "@/lib/cota/hourly/venue";

// GET /api/cota/hourly/risk: the signed-in hunter's exposure on Hyperliquid
// right now: balance, open positions, and what selling each would leave.
//
// All three reads are public per address, so this needs no key and no limit,
// and it is not behind the real-money gate: seeing what you hold is never
// closed. The address is always the session's own, never one passed in.
// When Hyperliquid does not answer this says so (502); it never answers
// "no position" for a read that failed.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

export async function GET(req: Request) {
  let wallet: string;
  try {
    const player = await requirePlayer(req);
    const limit = await checkLimit("hourly", {
      playerId: player.id,
      ip: clientIp(req),
    });
    if (!limit.ok) return json({ error: "slow down" }, 429);
    wallet = player.walletAddress.toLowerCase();
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    console.error("[cota/hourly/risk] auth failed", err);
    return json({ error: "server error" }, 500);
  }
  if (!isAddress(wallet)) return json({ error: "no wallet" }, 400);

  try {
    const account = parseAccount(await accountState(wallet));
    // Fees and books are only needed when something is open.
    const fills = account.positions.length > 0 ? await recentFills(wallet) : [];
    const positions = await Promise.all(
      account.positions.map(async (p) => ({
        ...p,
        closeNow: closeNow(
          p,
          parseBook(await orderBook(p.coin)),
          feesPaidOnOpen(fills, p.coin),
        ),
      })),
    );
    const body: Risk = {
      wallet,
      valueUsd: account.valueUsd,
      freeUsd: account.freeUsd,
      positions,
    };
    return json(body);
  } catch (err) {
    console.error(
      "[cota/hourly/risk] read failed",
      err instanceof Error ? err.message : err,
    );
    return json({ error: "unavailable" }, 502);
  }
}

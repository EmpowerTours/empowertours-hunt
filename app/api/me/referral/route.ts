import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import {
  MAX_REFERRAL_BOOST_MON,
  activeBoostCount,
  boostMon,
  ensureReferralCode,
} from "@/lib/referral/referral";

// GET /api/me/referral — the signed-in player's invite code and boost.
//
// The code is created on first request, which is how existing players get one
// without a backfill migration.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const player = await requirePlayer(req);
    const limit = await checkLimit("browse", {
      playerId: player.id,
      ip: clientIp(req),
    });
    if (!limit.ok) {
      return NextResponse.json({ error: "slow down" }, { status: 429 });
    }

    const now = new Date();
    const code = await ensureReferralCode(player.id);
    const [referred, qualified, active, latest] = await Promise.all([
      prisma.referral.count({ where: { referrerId: player.id } }),
      prisma.referral.count({
        where: { referrerId: player.id, qualifiedAt: { not: null } },
      }),
      activeBoostCount(player.id, now),
      prisma.referral.findFirst({
        where: {
          referrerId: player.id,
          qualifiedAt: { not: null },
          boostExpiresAt: { gt: now },
        },
        orderBy: { boostExpiresAt: "desc" },
        select: { boostExpiresAt: true },
      }),
    ]);

    return NextResponse.json({
      code,
      referred,
      qualified,
      activeBoosts: active,
      boostMon: boostMon(active),
      maxBoostMon: MAX_REFERRAL_BOOST_MON,
      boostEndsAt: latest?.boostExpiresAt?.toISOString() ?? null,
    });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ error: "sign in required" }, { status: 401 });
    }
    console.error("[me/referral] failed");
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}

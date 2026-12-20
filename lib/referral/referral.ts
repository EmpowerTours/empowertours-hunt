import { randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { generateReferralCode, normalizeReferralCode } from "./code";

// ---------------------------------------------------------------------------
// Referrals and the 24h spawn-cap boost.
//
// A player shares a link carrying their referral code. A NEW player who signs
// up through it is recorded as referred. The referral QUALIFIES on the referred
// player's first verified GPS action (a cache find or a spawn collect), and
// only if it is not a self-referral and the two signups did not come from the
// same network. A qualified referral raises the REFERRER's rolling 24h spawn
// cap by 1 MON for 24 hours, and at most MAX_REFERRAL_BOOST_MON of them count.
//
// The boost only widens the per-player daily cap. The hunt MON budget and the
// auto-approval caps are untouched and still bound every payout.
// ---------------------------------------------------------------------------

export const MAX_REFERRAL_BOOST_MON = 5;
export const REFERRAL_BOOST_HOURS = 24;
const ONE_MON_WEI = "1000000000000000000";

type Db = PrismaClient | Prisma.TransactionClient;

function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code: unknown }).code === "P2002"
  );
}

/** The player's referral code, generated and stored on first request. */
export async function ensureReferralCode(
  playerId: string,
  db: Db = prisma,
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.player.findUniqueOrThrow({
      where: { id: playerId },
      select: { referralCode: true },
    });
    if (row.referralCode) return row.referralCode;
    const code = generateReferralCode((n) => new Uint8Array(randomBytes(n)));
    try {
      // Conditional on still being null, so two concurrent requests cannot
      // hand the same player two different codes.
      const updated = await db.player.updateMany({
        where: { id: playerId, referralCode: null },
        data: { referralCode: code },
      });
      if (updated.count === 1) return code;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  throw new Error("could not allocate referral code");
}

/**
 * Records who referred a newly created player. Never throws for a bad code:
 * registration has already succeeded by the time this runs, and a referral is
 * a bonus, not a precondition of having an account.
 *
 * Returns what happened, for logs and tests.
 */
export async function attachReferral(args: {
  referredPlayerId: string;
  code: unknown;
  signupIpHash: string | null;
}): Promise<
  | "attached"
  | "no_code"
  | "unknown_code"
  | "self"
  | "already_referred"
> {
  const code = normalizeReferralCode(args.code);
  if (!code) return "no_code";
  try {
    const referrer = await prisma.player.findUnique({
      where: { referralCode: code },
      select: { id: true },
    });
    if (!referrer) return "unknown_code";
    if (referrer.id === args.referredPlayerId) return "self";
    await prisma.referral.create({
      data: {
        referrerId: referrer.id,
        referredPlayerId: args.referredPlayerId,
        signupIpHash: args.signupIpHash,
      },
    });
    return "attached";
  } catch (e) {
    if (isUniqueViolation(e)) return "already_referred";
    console.error("[referral] attach failed");
    return "no_code";
  }
}

/**
 * Called INSIDE the transaction of a verified GPS action by `playerId`.
 *
 * Qualifies the pending referral of this player, at most once: the WHERE
 * clause only matches a row that has not been decided yet, and the decision is
 * written in the same statement, so concurrent actions cannot qualify twice.
 *
 * It is also only the FIRST verified GPS action that decides. If the player
 * already had an accepted position before this one, the referral is closed
 * without a boost (this matters for referrals attached to players who had
 * already played, which normal signup cannot produce).
 *
 * Blocked, and closed without a boost, when:
 *   - referrer and referred are the same player
 *   - both signups carry the same IP hash
 *   - the referrer is suspended or deactivated
 *
 * Never throws: a referral bonus must not be able to roll back a real find or
 * collect. Errors are swallowed and logged.
 */
export async function qualifyReferralOnVerifiedAction(
  tx: Prisma.TransactionClient,
  playerId: string,
  now: Date,
): Promise<void> {
  try {
    await tx.$executeRawUnsafe("SAVEPOINT referral_qualify");
    const pending = await tx.referral.findUnique({
      where: { referredPlayerId: playerId },
      select: { id: true, decidedAt: true },
    });
    if (!pending || pending.decidedAt !== null) {
      await tx.$executeRawUnsafe("RELEASE SAVEPOINT referral_qualify");
      return;
    }

    // The current action's own audit row is written by the caller; count what
    // was accepted before it. Callers invoke this BEFORE writing that row.
    const priorAccepted = await tx.claimAttempt.count({
      where: { playerId, accepted: true },
    });

    const expires = new Date(
      now.getTime() + REFERRAL_BOOST_HOURS * 60 * 60 * 1000,
    );

    if (priorAccepted > 0) {
      await tx.$executeRaw`
        UPDATE "Referral"
           SET "decidedAt" = ${now},
               "blockedReason" = 'not_first_action'
         WHERE "id" = ${pending.id}
           AND "decidedAt" IS NULL`;
      return;
    }

    await tx.$executeRaw`
      UPDATE "Referral" r
         SET "decidedAt" = ${now},
             "qualifiedAt" = CASE WHEN ok.eligible THEN ${now}::timestamptz END,
             "boostExpiresAt" = CASE WHEN ok.eligible THEN ${expires}::timestamptz END,
             "blockedReason" = CASE
               WHEN ok.eligible THEN NULL
               WHEN ok.self_ref THEN 'self'
               WHEN ok.same_ip THEN 'same_ip'
               ELSE 'referrer_ineligible'
             END
        FROM (
          SELECT x."id",
                 (x."referrerId" = x."referredPlayerId") AS self_ref,
                 (x."signupIpHash" IS NOT NULL
                   AND p."signupIpHash" IS NOT NULL
                   AND x."signupIpHash" = p."signupIpHash") AS same_ip,
                 (x."referrerId" <> x."referredPlayerId"
                   AND NOT (x."signupIpHash" IS NOT NULL
                            AND p."signupIpHash" IS NOT NULL
                            AND x."signupIpHash" = p."signupIpHash")
                   AND p."active"
                   AND p."suspendedAt" IS NULL) AS eligible
            FROM "Referral" x
            JOIN "Player" p ON p."id" = x."referrerId"
           WHERE x."id" = ${pending.id}
        ) ok
       WHERE r."id" = ok."id"
         AND r."decidedAt" IS NULL`;
  } catch {
    // A failed statement leaves the Postgres transaction aborted, and the
    // caller's find or collect must still commit. Undo only this part.
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT referral_qualify').catch(
      () => undefined,
    );
    console.error("[referral] qualify failed");
    return;
  }
  await tx
    .$executeRawUnsafe("RELEASE SAVEPOINT referral_qualify")
    .catch(() => undefined);
}

/** Number of the referrer's qualified referrals whose boost is still live. */
export async function activeBoostCount(
  referrerId: string,
  now: Date,
  db: Db = prisma,
): Promise<number> {
  return db.referral.count({
    where: {
      referrerId,
      qualifiedAt: { not: null },
      boostExpiresAt: { gt: now },
    },
  });
}

export function boostMon(activeCount: number): number {
  return Math.max(0, Math.min(activeCount, MAX_REFERRAL_BOOST_MON));
}

export { ONE_MON_WEI };

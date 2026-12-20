import "./helpers/env";
import { describe, it, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { db, resetDatabase } from "./helpers/db";
import {
  makeHunt,
  makePlayer,
  makePlayerHunt,
  makeSpawn,
  testKey,
  type TestPlayer,
} from "./helpers/factories";
import { signedRequest, routeCtx } from "./helpers/http";
import { issueSession, SESSION_COOKIE } from "@/lib/auth/mera";
import { HUNT_DOMAIN, REGISTRATION_TYPES } from "@/lib/auth/eip712";
import { hashIp } from "@/lib/referral/ip";
import { POST as register } from "@/app/api/register/route";
import { POST as collect } from "@/app/api/hunt/[huntId]/spawn/collect/route";
import { POST as claim } from "@/app/api/hunt/[huntId]/claim/route";

/* ---------------------------------------------------------------------------
   Referrals and the 24h spawn-cap boost, against a real local Postgres.

   Every route is called directly with real signatures and sessions. Nothing
   here touches a production database, a chain or real money: payouts are only
   rows, and the payout cron is never run.
--------------------------------------------------------------------------- */

const AT = { lat: 21.017_9, lng: -101.256_1 };
const MON = 1_000_000_000_000_000_000n;

let ipCounter = 0;
const nextIp = () => `10.77.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

async function registerNew(args: {
  keyIndex: number;
  ip: string;
  ref?: string;
  cookieRef?: string;
}) {
  const account = privateKeyToAccount(testKey(args.keyIndex));
  const wallet = account.address;
  const clientTs = BigInt(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("base64url");
  const signature = await account.signTypedData({
    domain: HUNT_DOMAIN,
    types: REGISTRATION_TYPES,
    primaryType: "Registration",
    message: {
      wallet,
      turboUsername: "",
      passkeyCredentialId: "",
      clientTs,
      nonce,
    },
  });
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: "http://localhost",
    "x-forwarded-for": args.ip,
  };
  if (args.cookieRef !== undefined) headers.cookie = `hunt_ref=${args.cookieRef}`;
  const res = await register(
    new Request("http://localhost/api/register", {
      method: "POST",
      headers,
      body: JSON.stringify({
        wallet,
        turboUsername: "",
        passkeyCredentialId: "",
        clientTs: Number(clientTs),
        nonce,
        signature,
        ...(args.ref !== undefined ? { ref: args.ref } : {}),
      }),
    }),
  );
  const body = (await res.json()) as { playerId?: string };
  return { status: res.status, body, address: wallet.toLowerCase() };
}

async function collectOne(huntId: string, actor: TestPlayer, amount: bigint) {
  const hunt = await db.hunt.findUniqueOrThrow({ where: { id: huntId } });
  const spawn = await makeSpawn({
    hunt,
    player: actor.player,
    at: AT,
    amountMonWei: amount.toString(),
  });
  const req = await signedRequest({
    url: "http://localhost/api/hunt/x/spawn/collect",
    actor,
    huntId,
    lat: AT.lat,
    lng: AT.lng,
    accuracyM: 8,
    body: { spawnId: spawn.id },
    ip: nextIp(),
  });
  const res = await collect(req, routeCtx({ huntId }));
  const body = (await res.json()) as Record<string, unknown>;
  return body.collected === true ? "collected" : String(body.reason);
}

async function claimAt(huntId: string, actor: TestPlayer) {
  const res = await claim(
    new Request("http://localhost/api/hunt/x/claim", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE}=${issueSession(actor.address)}`,
        "x-forwarded-for": nextIp(),
      },
      body: JSON.stringify({
        lat: AT.lat,
        lng: AT.lng,
        accuracyM: 8,
        clientTs: new Date().toISOString(),
      }),
    }),
    routeCtx({ huntId }),
  );
  return (await res.json()) as Record<string, unknown>;
}

async function actorFor(playerId: string, keyIndex: number): Promise<TestPlayer> {
  const player = await db.player.findUniqueOrThrow({ where: { id: playerId } });
  return { player, privateKey: testKey(keyIndex), address: player.walletAddress };
}

async function referrerWithCode(index: number, code: string, ip = "203.0.113.1") {
  const r = await makePlayer(index);
  await db.player.update({
    where: { id: r.player.id },
    data: { referralCode: code, signupIpHash: hashIp(ip) },
  });
  return r;
}

describe("referral capture at registration", () => {
  beforeEach(resetDatabase);

  it("records a referral for a valid code sent in the body", async () => {
    const referrer = await referrerWithCode(900, "ABCD2345");
    const res = await registerNew({ keyIndex: 901, ip: nextIp(), ref: "abcd2345" });
    expect(res.status).toBe(200);
    const row = await db.referral.findUnique({
      where: { referredPlayerId: res.body.playerId! },
    });
    expect(row?.referrerId).toBe(referrer.player.id);
    expect(row?.qualifiedAt).toBeNull();
    const created = await db.player.findUniqueOrThrow({
      where: { id: res.body.playerId! },
    });
    expect(created.signupIpHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("records a referral from the hunt_ref cookie", async () => {
    const referrer = await referrerWithCode(902, "BCDE2345");
    const res = await registerNew({
      keyIndex: 903,
      ip: nextIp(),
      cookieRef: "BCDE2345",
    });
    expect(res.status).toBe(200);
    const row = await db.referral.findUnique({
      where: { referredPlayerId: res.body.playerId! },
    });
    expect(row?.referrerId).toBe(referrer.player.id);
  });

  it("ignores a malformed percent-encoded referral cookie and still registers", async () => {
    const res = await registerNew({
      keyIndex: 908,
      ip: nextIp(),
      cookieRef: "%",
    });
    expect(res.status).toBe(200);
    expect(res.body.playerId).toBeTruthy();
    expect(await db.referral.count()).toBe(0);
  });

  it("ignores an invalid or unknown code and still registers", async () => {
    await referrerWithCode(904, "CDEF2345");
    for (const [i, ref] of ["not a code", "O0O0O0O0", "ZZZZ9999", ""].entries()) {
      const res = await registerNew({ keyIndex: 910 + i, ip: nextIp(), ref });
      expect(res.status).toBe(200);
    }
    expect(await db.referral.count()).toBe(0);
    expect(await db.player.count()).toBe(5);
  });

  it("does not attach a referral to an existing player who re-registers", async () => {
    await referrerWithCode(920, "DEFG2345");
    const first = await registerNew({ keyIndex: 921, ip: nextIp() });
    const again = await registerNew({
      keyIndex: 921,
      ip: nextIp(),
      ref: "DEFG2345",
    });
    expect(again.status).toBe(200);
    expect(again.body.playerId).toBe(first.body.playerId);
    expect(await db.referral.count()).toBe(0);
  });
});

describe("qualification on the first verified GPS action", () => {
  beforeEach(resetDatabase);

  async function setup(opts: { sameIp?: boolean } = {}) {
    const referrer = await referrerWithCode(930, "EFGH2345", "198.51.100.7");
    const reg = await registerNew({
      keyIndex: 931,
      ip: opts.sameIp ? "198.51.100.7" : nextIp(),
      ref: "EFGH2345",
    });
    const friend = await actorFor(reg.body.playerId!, 931);
    const hunt = await makeHunt({
      spawnDailyCapWeiPerPlayer: MON.toString(),
    } as never);
    await makePlayerHunt(hunt.id, friend.player.id);
    return { referrer, friend, hunt };
  }

  it("qualifies once on a first spawn collect and sets a 24h boost", async () => {
    const { friend, hunt } = await setup();
    expect(await collectOne(hunt.id, friend, MON / 10n)).toBe("collected");
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(row.qualifiedAt).not.toBeNull();
    expect(row.blockedReason).toBeNull();
    const span = row.boostExpiresAt!.getTime() - row.qualifiedAt!.getTime();
    expect(span).toBe(24 * 60 * 60 * 1000);

    // A second action does not re-qualify or extend the boost.
    expect(await collectOne(hunt.id, friend, MON / 10n)).toBe("collected");
    const again = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(again.qualifiedAt!.getTime()).toBe(row.qualifiedAt!.getTime());
    expect(await db.referral.count()).toBe(1);
  });

  it("qualifies on a first cache find", async () => {
    const { friend, hunt } = await setup();
    await db.cache.create({
      data: {
        huntId: hunt.id,
        lat: AT.lat,
        lng: AT.lng,
        radiusMeters: 40,
        rewardCreditWei: "1000",
        label: "cache",
      },
    });
    const body = await claimAt(hunt.id, friend);
    expect(body.found).toBe(true);
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(row.qualifiedAt).not.toBeNull();
  });

  it("qualifies only once when the first actions race", async () => {
    const { friend, hunt } = await setup();
    await Promise.all([
      collectOne(hunt.id, friend, MON / 10n),
      collectOne(hunt.id, friend, MON / 10n),
    ]);
    const rows = await db.referral.findMany({
      where: { referredPlayerId: friend.player.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].qualifiedAt).not.toBeNull();
  });

  it("qualifies when a legacy referrer has no signupIpHash", async () => {
    const referrer = await referrerWithCode(935, "GHJK2345");
    expect(referrer.player.signupIpHash).toBeNull();
    const reg = await registerNew({
      keyIndex: 936,
      ip: nextIp(),
      ref: "GHJK2345",
    });
    const friend = await actorFor(reg.body.playerId!, 936);
    const hunt = await makeHunt({
      spawnDailyCapWeiPerPlayer: MON.toString(),
    } as never);
    await makePlayerHunt(hunt.id, friend.player.id);
    expect(await collectOne(hunt.id, friend, MON / 10n)).toBe("collected");
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(row.qualifiedAt).not.toBeNull();
    expect(row.blockedReason).toBeNull();
  });

  it("blocks the boost when both signed up from the same network", async () => {
    const { friend, hunt } = await setup({ sameIp: true });
    expect(await collectOne(hunt.id, friend, MON / 10n)).toBe("collected");
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(row.qualifiedAt).toBeNull();
    expect(row.blockedReason).toBe("same_ip");
    expect(row.decidedAt).not.toBeNull();
  });

  it("blocks the boost when the referrer is suspended", async () => {
    const { referrer, friend, hunt } = await setup();
    await db.player.update({
      where: { id: referrer.player.id },
      data: { suspendedAt: new Date() },
    });
    expect(await collectOne(hunt.id, friend, MON / 10n)).toBe("collected");
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: friend.player.id },
    });
    expect(row.qualifiedAt).toBeNull();
    expect(row.blockedReason).toBe("referrer_ineligible");
  });

  it("refuses a self-referral row even if one exists", async () => {
    const me = await referrerWithCode(940, "FGHJ2345");
    await db.referral.create({
      data: { referrerId: me.player.id, referredPlayerId: me.player.id },
    });
    const hunt = await makeHunt();
    await makePlayerHunt(hunt.id, me.player.id);
    expect(await collectOne(hunt.id, me, MON / 10n)).toBe("collected");
    const row = await db.referral.findUniqueOrThrow({
      where: { referredPlayerId: me.player.id },
    });
    expect(row.qualifiedAt).toBeNull();
    expect(row.blockedReason).toBe("self");
  });
});

describe("the referrer's 24h spawn cap boost", () => {
  beforeEach(resetDatabase);

  async function referrerHunt(opts: {
    capMon: bigint;
    budgetMon?: bigint;
    boosts: number;
    expired?: number;
  }) {
    const referrer = await makePlayer(950);
    const hunt = await makeHunt({
      spawnDailyCapWeiPerPlayer: opts.capMon.toString(),
      budgetMonWei: (opts.budgetMon ?? 100n * MON).toString(),
    } as never);
    await makePlayerHunt(hunt.id, referrer.player.id);
    const now = Date.now();
    let k = 0;
    const add = async (expiresAt: Date) => {
      const friend = await makePlayer(960 + k++);
      await db.referral.create({
        data: {
          referrerId: referrer.player.id,
          referredPlayerId: friend.player.id,
          decidedAt: new Date(expiresAt.getTime() - 86_400_000),
          qualifiedAt: new Date(expiresAt.getTime() - 86_400_000),
          boostExpiresAt: expiresAt,
        },
      });
    };
    for (let i = 0; i < opts.boosts; i++) await add(new Date(now + 3_600_000));
    for (let i = 0; i < (opts.expired ?? 0); i++)
      await add(new Date(now - 1_000));
    return { referrer, hunt };
  }

  it("adds +1 MON to the 24h cap per active qualified referral", async () => {
    const { referrer, hunt } = await referrerHunt({ capMon: MON, boosts: 1 });
    expect(await collectOne(hunt.id, referrer, MON)).toBe("collected");
    expect(await collectOne(hunt.id, referrer, MON)).toBe("collected");
    expect(await collectOne(hunt.id, referrer, MON)).toBe(
      "player_daily_cap_reached",
    );
  });

  it("gives no boost without referrals", async () => {
    const { referrer, hunt } = await referrerHunt({ capMon: MON, boosts: 0 });
    expect(await collectOne(hunt.id, referrer, MON)).toBe("collected");
    expect(await collectOne(hunt.id, referrer, MON)).toBe(
      "player_daily_cap_reached",
    );
  });

  it("caps the boost at +5 MON", async () => {
    const { referrer, hunt } = await referrerHunt({ capMon: MON, boosts: 7 });
    // 2 MON drops, so the 7th request (past the per-player rate limit of 6)
    // is not needed: 1 MON cap + 5 MON boost = 6 MON = three drops.
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++)
      outcomes.push(await collectOne(hunt.id, referrer, 2n * MON));
    expect(outcomes).toEqual([
      "collected",
      "collected",
      "collected",
      "player_daily_cap_reached",
    ]);
  });

  it("ignores boosts older than 24h", async () => {
    const { referrer, hunt } = await referrerHunt({
      capMon: MON,
      boosts: 0,
      expired: 3,
    });
    expect(await collectOne(hunt.id, referrer, MON)).toBe("collected");
    expect(await collectOne(hunt.id, referrer, MON)).toBe(
      "player_daily_cap_reached",
    );
  });

  it("stays bounded by the hunt MON budget", async () => {
    const { referrer, hunt } = await referrerHunt({
      capMon: MON,
      budgetMon: MON,
      boosts: 5,
    });
    expect(await collectOne(hunt.id, referrer, MON)).toBe("collected");
    expect(await collectOne(hunt.id, referrer, MON)).toBe(
      "hunt_budget_exhausted",
    );
  });

  it("does not turn on spawns when the daily cap is 0", async () => {
    const { referrer, hunt } = await referrerHunt({ capMon: 0n, boosts: 3 });
    expect(await collectOne(hunt.id, referrer, MON / 100n)).toBe(
      "player_daily_cap_reached",
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// Profile route against an in-memory CotasProfile table that enforces the same
// case-insensitive uniqueness the real unique index on aliasKey does.

const auth = vi.hoisted(() => ({
  player: null as null | {
    id: string;
    walletAddress: string;
    active: boolean;
    suspendedAt: Date | null;
  },
}));
const db = vi.hoisted(() => ({
  rows: new Map<string, { alias: string; aliasKey: string; listed: boolean }>(),
}));

vi.mock("@/lib/auth", () => {
  class AuthError extends Error {}
  return {
    AuthError,
    clientIp: () => "127.0.0.1",
    requirePlayer: async () => {
      if (!auth.player) throw new AuthError("unauthenticated");
      return auth.player;
    },
  };
});
vi.mock("@/lib/ratelimit", () => ({
  checkLimit: async () => ({ ok: true, remaining: 1, resetAt: 0 }),
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    cotasProfile: {
      upsert: async ({
        where,
        create,
      }: {
        where: { playerId: string };
        create: { alias: string; aliasKey: string; listed: boolean };
      }) => {
        for (const [id, r] of db.rows)
          if (id !== where.playerId && r.aliasKey === create.aliasKey)
            throw Object.assign(new Error("dup"), { code: "P2002" });
        db.rows.set(where.playerId, {
          alias: create.alias,
          aliasKey: create.aliasKey,
          listed: create.listed,
        });
        return {};
      },
      findUnique: async ({ where }: { where: { playerId: string } }) =>
        db.rows.get(where.playerId) ?? null,
    },
  },
}));

import { aliasProblem } from "./profile";

const post = (body: unknown) =>
  new Request("http://localhost/api/chipboard/profile", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const asPlayer = (id: string) => {
  auth.player = {
    id,
    walletAddress: "0x00000000000000000000000000000000000000a1",
    active: true,
    suspendedAt: null,
  };
};

describe("aliasProblem", () => {
  it("accepts 3-16 of letters, digits and _ only", () => {
    expect(aliasProblem("Lupita_7")).toBeNull();
    for (const bad of [
      "ab",
      "a".repeat(17),
      "has space",
      "émoji",
      "a-b",
      5,
      null,
      "<b>x</b>",
    ])
      expect(aliasProblem(bad)).toBe("format");
  });
  it("refuses names that read as the platform, in any case", () => {
    for (const r of ["admin", "EmpowerTours", "SUPPORT", "Anonymous", "you"])
      expect(aliasProblem(r)).toBe("reserved");
  });
});

describe("/api/chipboard/profile", () => {
  beforeEach(() => {
    db.rows.clear();
    auth.player = null;
  });

  it("requires sign-in", async () => {
    const { GET, POST } = await import("@/app/api/chipboard/profile/route");
    expect(
      (await GET(new Request("http://localhost/api/chipboard/profile"))).status,
    ).toBe(401);
    expect((await POST(post({ alias: "abc", listed: true }))).status).toBe(401);
  });

  it("sets, reads back, and keeps names unique ignoring case", async () => {
    const { GET, POST } = await import("@/app/api/chipboard/profile/route");
    asPlayer("p1");
    expect((await POST(post({ alias: "Lupita", listed: true }))).status).toBe(
      200,
    );
    const me = await (
      await GET(new Request("http://localhost/api/chipboard/profile"))
    ).json();
    expect(me).toEqual({ alias: "Lupita", listed: true });

    asPlayer("p2");
    expect((await POST(post({ alias: "LUPITA", listed: false }))).status).toBe(
      409,
    );
    asPlayer("p1");
    expect((await POST(post({ alias: "lupita", listed: false }))).status).toBe(
      200,
    ); // own name, new case
  });

  it("rejects bad input with a reason", async () => {
    const { POST } = await import("@/app/api/chipboard/profile/route");
    asPlayer("p1");
    expect((await POST(post("not json"))).status).toBe(400);
    expect((await POST(post({ alias: "ok_name" }))).status).toBe(400); // listed missing
    expect(
      await (await POST(post({ alias: "x", listed: true }))).json(),
    ).toEqual({ error: "3-16 letters, digits or _" });
    expect(
      await (await POST(post({ alias: "admin", listed: true }))).json(),
    ).toEqual({ error: "that name is reserved" });
  });

  it("refuses inactive accounts", async () => {
    const { POST } = await import("@/app/api/chipboard/profile/route");
    auth.player = {
      id: "p9",
      walletAddress: "0x00000000000000000000000000000000000000a1",
      active: false,
      suspendedAt: null,
    };
    expect((await POST(post({ alias: "abc", listed: true }))).status).toBe(403);
  });
});

import { NextResponse } from "next/server";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { aliasProblem, getProfile, setProfile } from "@/lib/chipboard/profile";

// ---------------------------------------------------------------------------
// GET  /api/chipboard/profile — the signed-in player's own name and whether it
//                               is shown on boards.
// POST /api/chipboard/profile — set it: {"alias": "Lupita_7", "listed": true}.
//
// A name is opt-in: it appears on boards only while `listed` is true. 3-16 of
// [A-Za-z0-9_], unique ignoring case, and never a name that reads as the platform
// (lib/chipboard/profile.ts). Same rate limit as the rest of Chip Board.
// ---------------------------------------------------------------------------

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

async function player(req: Request) {
  const p = await requirePlayer(req);
  if (!p.active || p.suspendedAt)
    return { error: json({ error: "account inactive" }, 403) };
  const limit = await checkLimit("chipboard", {
    playerId: p.id,
    ip: clientIp(req),
  });
  if (!limit.ok) return { error: json({ error: "slow down" }, 429) };
  return { p };
}

function failed(where: string, err: unknown) {
  if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
  console.error(
    `[chipboard/profile] ${where} failed:`,
    err instanceof Error ? err.name : "unknown",
  );
  return json({ error: "server error" }, 500);
}

export async function GET(req: Request) {
  try {
    const r = await player(req);
    if (r.error) return r.error;
    const prof = await getProfile(r.p.id);
    return json({ alias: prof?.alias ?? null, listed: prof?.listed ?? false });
  } catch (err) {
    return failed("get", err);
  }
}

export async function POST(req: Request) {
  try {
    const r = await player(req);
    if (r.error) return r.error;
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "send JSON" }, 400);
    }
    const { alias, listed } = (body ?? {}) as {
      alias?: unknown;
      listed?: unknown;
    };
    if (typeof listed !== "boolean")
      return json({ error: "listed must be true or false" }, 400);
    const problem = aliasProblem(alias);
    if (problem === "format")
      return json({ error: "3-16 letters, digits or _" }, 400);
    if (problem === "reserved")
      return json({ error: "that name is reserved" }, 400);
    const out = await setProfile(r.p.id, alias as string, listed);
    if (out === "taken") return json({ error: "that name is taken" }, 409);
    return json({ alias, listed });
  } catch (err) {
    return failed("set", err);
  }
}

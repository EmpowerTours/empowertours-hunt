import { NextResponse } from "next/server";
import { AuthError, clientIp, requirePlayer } from "@/lib/auth";
import { checkLimit } from "@/lib/ratelimit";
import { hourlyAccess } from "@/lib/cota/hourly/gate";
import {
  BadRequest,
  classify,
  forward,
  mandateUrl,
  MINE,
  minePath,
  shapeBody,
} from "@/lib/cota/hourly/mandate";

// /api/cota/hourly/mandate/<call>: the hourly board's calls to Mandate.
//
// Signed in for everything. A call that can open a trade also needs the
// real-money allowlist and an allowed country; the ways out (sell now, stop,
// status) need neither, because a gate that traps money is worse than none.
// See lib/cota/hourly/mandate.ts for what is forwarded and what is fixed here.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

async function handle(
  req: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const path = (await ctx.params).path.join("/");
  const call = classify(req.method, path);
  if (!call) return json({ error: "not found" }, 404);
  const base = mandateUrl();
  if (!base)
    return json({ error: "trading is not set up on this deployment" }, 503);
  try {
    const player = await requirePlayer(req);
    if (!player.active || player.suspendedAt)
      return json({ error: "account inactive" }, 403);
    const limit = await checkLimit("hourly", {
      playerId: player.id,
      ip: clientIp(req),
    });
    if (!limit.ok) return json({ error: "slow down" }, 429);
    if (call.opens) {
      const access = await hourlyAccess(req, player.walletAddress);
      if (!access.open)
        return json({ error: "closed", reason: access.reason }, 403);
    }
    let body: Record<string, unknown> | undefined;
    if (call.method === "POST") {
      let raw: unknown;
      try {
        raw = await req.json();
      } catch {
        return json({ error: "body must be JSON" }, 400);
      }
      body = shapeBody(path, raw, player.walletAddress);
    }
    const out = await forward(
      base,
      call.method,
      path === MINE ? minePath(player.walletAddress) : path,
      body,
    );
    return json(out.body, out.status);
  } catch (err) {
    if (err instanceof AuthError) return json({ error: "sign in first" }, 401);
    if (err instanceof BadRequest) return json({ error: err.message }, 400);
    console.error("[cota/hourly/mandate] failed", path, err);
    return json({ error: "unavailable" }, 500);
  }
}

export const GET = handle;
export const POST = handle;

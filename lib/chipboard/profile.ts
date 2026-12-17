// A player's public name on Chip Board. Opt-in: a name shows on boards only while
// `listed` is on; until then the player is "Anonymous N". Same table and rules as
// Cota Práctica's (CotasProfile), so one name serves every Cota board.

import { prisma } from "@/lib/db/prisma";

const ALIAS = /^[A-Za-z0-9_]{3,16}$/;

/** Names nobody may take: they would read as the platform or its people speaking. */
const RESERVED = new Set([
  "admin",
  "administrator",
  "moderator",
  "mod",
  "support",
  "staff",
  "official",
  "system",
  "empowertours",
  "empower_tours",
  "cota",
  "chipboard",
  "chip_board",
  "earvin",
  "earvingallardo",
  "unify34",
  "anonymous",
  "you",
]);

export type AliasProblem = "format" | "reserved";

/** Why an alias is not allowed, or null when it is. */
export function aliasProblem(a: unknown): AliasProblem | null {
  if (typeof a !== "string" || !ALIAS.test(a)) return "format";
  if (RESERVED.has(a.toLowerCase())) return "reserved";
  return null;
}

/** Set the alias and whether to be listed. Uniqueness is case-insensitive. */
export async function setProfile(
  playerId: string,
  alias: string,
  listed: boolean,
): Promise<"ok" | "taken"> {
  try {
    await prisma.cotasProfile.upsert({
      where: { playerId },
      create: { playerId, alias, aliasKey: alias.toLowerCase(), listed },
      update: { alias, aliasKey: alias.toLowerCase(), listed },
    });
    return "ok";
  } catch (err) {
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "P2002"
    )
      return "taken";
    throw err;
  }
}

export async function getProfile(playerId: string) {
  return prisma.cotasProfile.findUnique({
    where: { playerId },
    select: { alias: true, listed: true },
  });
}

/** Listed aliases for the given player ids (unlisted and unnamed players are absent). */
export async function listedAliases(
  playerIds: string[],
): Promise<Map<string, string>> {
  if (playerIds.length === 0) return new Map();
  const rows = await prisma.cotasProfile.findMany({
    where: { playerId: { in: playerIds }, listed: true },
    select: { playerId: true, alias: true },
  });
  return new Map(rows.map((r) => [r.playerId, r.alias]));
}

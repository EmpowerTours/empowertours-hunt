import { createHmac } from "node:crypto";

// A keyed hash of the signup IP, so two signups can be compared for "same
// network" without the raw address ever being stored. Keyed with a server
// secret: the IPv4 space is small enough that an unkeyed hash is reversible by
// brute force in seconds.
//
// Returns null when the IP is unknown or no secret is configured. Null never
// counts as a match, so a missing hash can only ever fail to BLOCK a boost,
// never grant one that the other checks would refuse.
export function hashIp(ip: string | null | undefined): string | null {
  if (!ip || ip === "unknown") return null;
  const secret =
    process.env.REFERRAL_IP_HASH_SECRET?.trim() ||
    process.env.AUTH_SESSION_SECRET?.trim();
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(`referral-ip:${ip.trim().toLowerCase()}`)
    .digest("hex");
}

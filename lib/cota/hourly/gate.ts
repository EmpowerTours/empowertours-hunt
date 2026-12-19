// Who may open something on the hourly board, asked once per request.
//
// Three checks, in the order a refusal is most useful to the caller:
//   1. signed in (the route does this before calling here),
//   2. on the real-money allowlist (lib/cota/real-money.ts, fails closed),
//      unless the hourly board has been opened to everyone (see below),
//   3. in a country where the board is offered (./countries.ts, fails closed).
//
// Getting money OUT (sell now, stop, status) never comes through here.

import {
  clientIpFromHeaders,
  countryFromHeaders,
  countryFromIp,
} from "@/lib/i18n/geo";
import { REAL_MONEY_CLOSED, realMoneyAllowed } from "@/lib/cota/real-money";
import { COUNTRY_BLOCKED, hourlyCountryAllowed } from "./countries";

// ## Opening the hourly board on its own
//
// The allowlist keeps real-money Cota founder-only until Hunt is registered for
// Acuerdo 115/2026. That rule is about virtual assets, and its definition leaves
// out assets denominated in a currency. The hourly board takes USDC in and
// trades contracts settled in USDC; it never swaps, holds or moves MON or any
// other token. So it has its own switch, and the desk swap, Kuru spot and the
// bridge, which do move MON, stay behind the allowlist.
//
// `COTA_HOURLY_PUBLIC=1` (exactly) opens it to every signed-in hunter in an
// allowed country. Anything else leaves the allowlist in force.
export const HOURLY_PUBLIC_ENV = "COTA_HOURLY_PUBLIC";

export function hourlyPublic(
  raw: string | undefined = process.env[HOURLY_PUBLIC_ENV],
): boolean {
  return raw === "1";
}

/** Whether `wallet` passes the money check for the hourly board. */
export function hourlyMoneyAllowed(
  wallet: string | null | undefined,
  publicRaw: string | undefined = process.env[HOURLY_PUBLIC_ENV],
  allowlistRaw?: string,
): boolean {
  if (!wallet) return false;
  return hourlyPublic(publicRaw) || realMoneyAllowed(wallet, allowlistRaw);
}

/** The country this request comes from, or null when it cannot be worked out. */
export async function countryOf(req: Request): Promise<string | null> {
  const fromEdge = countryFromHeaders(req.headers);
  if (fromEdge) return fromEdge;
  const ip = clientIpFromHeaders(req.headers);
  return ip ? await countryFromIp(ip) : null;
}

export type HourlyRefusal = typeof REAL_MONEY_CLOSED | typeof COUNTRY_BLOCKED;

export interface HourlyAccess {
  open: boolean;
  reason: HourlyRefusal | null;
  country: string | null;
}

export async function hourlyAccess(
  req: Request,
  wallet: string | null | undefined,
): Promise<HourlyAccess> {
  if (!hourlyMoneyAllowed(wallet))
    return { open: false, reason: REAL_MONEY_CLOSED, country: null };
  const country = await countryOf(req);
  if (!hourlyCountryAllowed(country))
    return { open: false, reason: COUNTRY_BLOCKED, country };
  return { open: true, reason: null, country };
}

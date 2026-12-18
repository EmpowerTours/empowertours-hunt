// Who may open something on the hourly board, asked once per request.
//
// Three checks, in the order a refusal is most useful to the caller:
//   1. signed in (the route does this before calling here),
//   2. on the real-money allowlist (lib/cota/real-money.ts, fails closed),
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
  if (!realMoneyAllowed(wallet))
    return { open: false, reason: REAL_MONEY_CLOSED, country: null };
  const country = await countryOf(req);
  if (!hourlyCountryAllowed(country))
    return { open: false, reason: COUNTRY_BLOCKED, country };
  return { open: true, reason: null, country };
}

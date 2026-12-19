// Where the real-money hourly board may be offered.
//
// The free Chip Board is open everywhere. The hourly board places a real
// leveraged BTC trade on Hyperliquid, so it is refused where the venue itself
// refuses people, and where leveraged crypto trading is banned or tightly
// restricted for ordinary customers. Mexico is allowed.
//
// The list is a setting, not code: `COTA_HOURLY_BLOCKED_COUNTRIES` (comma
// separated ISO 3166-1 alpha-2 codes) REPLACES the default below when it holds
// at least one valid code, so counsel's answer changes a variable.
//
// ## Fails closed
//
// A request whose country cannot be worked out is refused. Geo-IP is a best
// effort and a VPN defeats it; this check keeps the product from being offered
// where it should not be, and is not proof of where anyone is.
//
// Not resolvable at country level: Ontario alone (all of Canada is blocked),
// and the sanctioned regions of Ukraine (the venue blocks those itself).

export const HOURLY_BLOCKED_ENV = "COTA_HOURLY_BLOCKED_COUNTRIES";

/** The refusal code a blocked request carries. */
export const COUNTRY_BLOCKED = "country_blocked" as const;

const EU = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
] as const;

export const DEFAULT_BLOCKED_COUNTRIES: readonly string[] = [
  // Refused by Hyperliquid's own terms.
  "US",
  "CA",
  // Sanctioned.
  "CU",
  "IR",
  "KP",
  "SY",
  "RU",
  // Retail crypto derivatives banned (UK) or held to CFD rules this product does not meet (EU).
  "GB",
  ...EU,
  // Retail crypto derivatives restricted; unverified, blocked until counsel says otherwise.
  "JP",
  "HK",
  "SG",
  "CN",
  "KR",
];

const CODE = /^[A-Za-z]{2}$/;

/** The blocked set in force: the variable if it names any country, else the default. */
export function blockedCountries(
  raw: string | undefined = process.env[HOURLY_BLOCKED_ENV],
): ReadonlySet<string> {
  const fromEnv = (raw ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter((c) => CODE.test(c))
    .map((c) => c.toUpperCase());
  return new Set(fromEnv.length > 0 ? fromEnv : DEFAULT_BLOCKED_COUNTRIES);
}

/** Whether someone in `country` may be offered the hourly board. Unknown is no. */
export function hourlyCountryAllowed(
  country: string | null | undefined,
  raw: string | undefined = process.env[HOURLY_BLOCKED_ENV],
): boolean {
  if (!country || !CODE.test(country)) return false;
  return !blockedCountries(raw).has(country.toUpperCase());
}

export const COUNTRY_BLOCKED_TEXT = {
  en: "The hourly board with real trades is not available where you are. The free Chip Board is.",
  es: "El tablero por hora con operaciones reales no está disponible donde estás. El Chip Board gratis sí.",
} as const;

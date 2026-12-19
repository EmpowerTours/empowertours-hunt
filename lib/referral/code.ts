// Referral codes. Pure: no DB, no clock, safe to import from the browser.
//
// A code is 8 characters from an alphabet with no 0/O/1/I/L, so it survives
// being read off a phone screen and typed by hand. Codes are compared
// uppercased; anything that is not exactly a code is treated as "no referral"
// rather than an error, because a mistyped link must never stop a signup.

export const REFERRAL_CODE_LENGTH = 8;
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

/** The cookie (and localStorage key) that carries a ?ref= code to signup. */
export const REFERRAL_COOKIE = "hunt_ref";
export const REFERRAL_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Uppercased code if `value` is a well-formed referral code, else null. */
export function normalizeReferralCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** A fresh random code. Uniqueness is enforced by the database, not here. */
export function generateReferralCode(
  random: (n: number) => Uint8Array = (n) =>
    crypto.getRandomValues(new Uint8Array(n)),
): string {
  let out = "";
  // Rejection sampling keeps every character equally likely.
  while (out.length < REFERRAL_CODE_LENGTH) {
    for (const byte of random(REFERRAL_CODE_LENGTH * 2)) {
      if (byte >= 248) continue; // 248 = 8 * 31
      out += ALPHABET[byte % ALPHABET.length];
      if (out.length === REFERRAL_CODE_LENGTH) break;
    }
  }
  return out;
}

/** Reads one cookie value out of a Cookie header. */
export function readCookie(
  header: string | null,
  name: string,
): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

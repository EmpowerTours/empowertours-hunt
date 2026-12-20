import {
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE_SECONDS,
  normalizeReferralCode,
} from "./code";

// Browser-side capture of ?ref=CODE from an invite link. Stored in a
// first-party cookie, which the browser sends with POST /api/register on its
// own, and in localStorage as a fallback for browsers that drop cookies.
// Nothing here decides anything: the server validates the code again.

export function storeReferralCode(raw: unknown): string | null {
  const code = normalizeReferralCode(raw);
  if (!code) return null;
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${REFERRAL_COOKIE}=${code}; Path=/; Max-Age=${REFERRAL_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
  } catch {
    /* storage refused: localStorage below may still work */
  }
  try {
    localStorage.setItem(REFERRAL_COOKIE, code);
  } catch {
    /* private mode */
  }
  return code;
}

export function captureReferralFromUrl(search: string): string | null {
  return storeReferralCode(new URLSearchParams(search).get("ref"));
}

/** The stored code, for sending in the registration body. */
export function storedReferralCode(): string | null {
  try {
    const fromCookie = document.cookie
      .split(";")
      .map((p) => p.trim())
      .find((p) => p.startsWith(`${REFERRAL_COOKIE}=`));
    const cookieCode = normalizeReferralCode(
      fromCookie?.slice(REFERRAL_COOKIE.length + 1),
    );
    if (cookieCode) return cookieCode;
  } catch {
    /* ignore */
  }
  try {
    return normalizeReferralCode(localStorage.getItem(REFERRAL_COOKIE));
  } catch {
    return null;
  }
}

"use client";

import { useEffect, useState } from "react";
import { normalizeReferralCode } from "@/lib/referral/code";

// The signed-in player's referral code, or null while unknown or signed out.
// Cached per page load so several share buttons cost one request.

let cached: Promise<string | null> | null = null;

export function fetchReferralCode(): Promise<string | null> {
  cached ??= fetch("/api/me/referral", { credentials: "same-origin" })
    .then(async (res) => {
      if (!res.ok) {
        cached = null;
        return null;
      }
      const body = (await res.json()) as { code?: unknown };
      return normalizeReferralCode(body.code);
    })
    .catch(() => {
      cached = null;
      return null;
    });
  return cached;
}

export function useReferralCode(): string | null {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let ignore = false;
    void fetchReferralCode().then((c) => {
      if (!ignore) setCode(c);
    });
    return () => {
      ignore = true;
    };
  }, []);
  return code;
}

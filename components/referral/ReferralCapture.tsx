"use client";

import { useEffect } from "react";
import { captureReferralFromUrl } from "@/lib/referral/capture";

/** Renders nothing. Remembers ?ref=CODE from an invite link for signup. */
export function ReferralCapture() {
  useEffect(() => {
    captureReferralFromUrl(window.location.search);
  }, []);
  return null;
}

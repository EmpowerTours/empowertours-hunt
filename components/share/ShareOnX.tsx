"use client";

import { useLocale } from "next-intl";
import { trackFeature } from "@/components/analytics/track";
import { buildXShareUrl, type ShareMoment } from "@/lib/share/x";
import { useReferralCode } from "./useReferralCode";

/**
 * Opens X's composer with a ready post. The shared link carries the player's
 * referral code once it has loaded; before that it is the plain link, so the
 * button always works.
 */
export function ShareOnX({
  moment,
  className = "",
}: {
  moment: ShareMoment;
  className?: string;
}) {
  const locale = useLocale();
  const code = useReferralCode();
  const href = buildXShareUrl({ moment, locale, referralCode: code });
  const label = locale === "es" ? "Compartir en X" : "Share on X";

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() =>
        trackFeature("x_share", { moment, has_referral: code !== null })
      }
      className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-2 border-current px-5 text-base font-semibold ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        aria-hidden
        fill="currentColor"
      >
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
      {label}
    </a>
  );
}

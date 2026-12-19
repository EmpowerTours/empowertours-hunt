import { normalizeReferralCode } from "@/lib/referral/code";

// "Share on X" links. Pure, so the text and the URL can be tested exactly.
//
// The link opens X's post composer with the text and URL filled in. The player
// posts from their own account, so no X API key or OAuth is involved.
//
// Rules this file holds:
//   * No emojis in any post text.
//   * A cache find share never names the cache or says where it is. Hidden
//     cache positions are the game, so the text is generic and the link goes
//     to the site root, never to a hunt page.

export type ShareLocale = "en" | "es";
export type ShareMoment = "dime" | "cache" | "spawn";

export const SHARE_SITE_ORIGIN = "https://hunt.empowertours.xyz";

const TEXT: Record<ShareMoment, Record<ShareLocale, string>> = {
  dime: {
    en: "I just claimed Dime Que Si by Unify34 on EmpowerTours Hunt. Free, no app, no seed phrase.",
    es: "Acabo de reclamar Dime Que Si de Unify34 en EmpowerTours Hunt. Gratis, sin app y sin frase semilla.",
  },
  cache: {
    en: "I just found a hidden cache on EmpowerTours Hunt, a GPS game where you walk your city and find rewards.",
    es: "Acabo de encontrar un caché escondido en EmpowerTours Hunt, un juego GPS donde caminas tu ciudad y encuentras recompensas.",
  },
  spawn: {
    en: "I just collected a MON reward on EmpowerTours Hunt, a GPS game where you walk your city and find rewards.",
    es: "Acabo de recoger una recompensa en MON en EmpowerTours Hunt, un juego GPS donde caminas tu ciudad y encuentras recompensas.",
  },
};

const PATH: Record<ShareMoment, string> = {
  dime: "/dime",
  cache: "/",
  spawn: "/",
};

export function shareText(moment: ShareMoment, locale: string): string {
  return TEXT[moment][locale === "es" ? "es" : "en"];
}

/** The page a shared post links to, with ?ref=CODE when the player has one. */
export function shareTargetUrl(
  moment: ShareMoment,
  referralCode: string | null | undefined,
  origin: string = SHARE_SITE_ORIGIN,
): string {
  const url = new URL(PATH[moment], origin);
  const code = normalizeReferralCode(referralCode);
  if (code) url.searchParams.set("ref", code);
  return url.toString();
}

export function buildXShareUrl(args: {
  moment: ShareMoment;
  locale: string;
  referralCode?: string | null;
  origin?: string;
}): string {
  const intent = new URL("https://x.com/intent/post");
  intent.searchParams.set("text", shareText(args.moment, args.locale));
  intent.searchParams.set(
    "url",
    shareTargetUrl(args.moment, args.referralCode, args.origin),
  );
  return intent.toString();
}

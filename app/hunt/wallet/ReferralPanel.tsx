"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { Panel } from "@/components/ui/primitives";
import { trackFeature } from "@/components/analytics/track";

// The player's invite link, how many friends used it, and the spawn-cap boost
// those friends earned. Renders nothing until the data loads, and nothing at
// all if it cannot load, so it never pushes the balances down with an error.

interface ReferralInfo {
  code: string;
  referred: number;
  qualified: number;
  activeBoosts: number;
  boostMon: number;
  maxBoostMon: number;
  boostEndsAt: string | null;
}

const T = {
  en: {
    title: "Invite friends",
    body: "Share your link. When a friend who joined through it makes their first find or collects their first reward, your 24-hour MON limit goes up by 1 MON for 24 hours.",
    copy: "Copy link",
    copied: "Copied",
    share: "Share on X",
    shareText:
      "Join me on EmpowerTours Hunt, a GPS game where you walk your city and find rewards.",
    stats: (referred: number, qualified: number) =>
      `${referred} joined, ${qualified} qualified`,
    boost: (mon: number, max: number) =>
      `Active boost: +${mon} MON per 24 hours (max +${max})`,
    until: (when: string) => `Latest boost ends ${when}`,
  },
  es: {
    title: "Invita a tus amigos",
    body: "Comparte tu enlace. Cuando un amigo que se unió con él hace su primer hallazgo o recoge su primera recompensa, tu límite de MON de 24 horas sube 1 MON durante 24 horas.",
    copy: "Copiar enlace",
    copied: "Copiado",
    share: "Compartir en X",
    shareText:
      "Únete a EmpowerTours Hunt, un juego GPS donde caminas tu ciudad y encuentras recompensas.",
    stats: (referred: number, qualified: number) =>
      `${referred} se unieron, ${qualified} calificaron`,
    boost: (mon: number, max: number) =>
      `Impulso activo: +${mon} MON por 24 horas (máx. +${max})`,
    until: (when: string) => `El último impulso termina ${when}`,
  },
} as const;

export function ReferralPanel() {
  const locale = useLocale() === "es" ? "es" : "en";
  const t = T[locale];
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback((signal?: AbortSignal) => {
    fetch("/api/me/referral", {
      credentials: "same-origin",
      signal,
    })
      .then((r) => (r.ok ? (r.json() as Promise<ReferralInfo>) : null))
      .then((d) => d && setInfo(d))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh(controller.signal);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      controller.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!info || info.boostMon <= 0) return;
    const controller = new AbortController();
    const interval = window.setInterval(() => refresh(controller.signal), 60_000);
    let expiryTimer: number | undefined;
    if (info.boostEndsAt) {
      const ms = Date.parse(info.boostEndsAt) - Date.now() + 1_000;
      if (Number.isFinite(ms) && ms > 0 && ms < 2_147_483_647) {
        expiryTimer = window.setTimeout(() => refresh(controller.signal), ms);
      }
    }
    return () => {
      window.clearInterval(interval);
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer);
      controller.abort();
    };
  }, [info, refresh]);

  if (!info) return null;

  const link = `https://hunt.empowertours.xyz/?ref=${info.code}`;
  const intent = new URL("https://x.com/intent/post");
  intent.searchParams.set("text", t.shareText);
  intent.searchParams.set("url", link);

  return (
    <Panel className="space-y-3">
      <p className="text-ink-dim font-mono text-[11px] tracking-[0.18em] uppercase">
        {t.title}
      </p>
      <p className="text-ink-dim text-sm leading-snug">{t.body}</p>
      <p className="text-phosphor font-mono text-sm break-all">{link}</p>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(link)
              .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2_000);
              })
              .catch(() => undefined);
          }}
          className="border-hull-line text-ink min-h-12 rounded-2xl border-2 px-3 text-sm font-semibold"
        >
          {copied ? t.copied : t.copy}
        </button>
        <a
          href={intent.toString()}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() =>
            trackFeature("x_share", { moment: "invite", has_referral: true })
          }
          className="border-hull-line text-ink flex min-h-12 items-center justify-center rounded-2xl border-2 px-3 text-sm font-semibold"
        >
          {t.share}
        </a>
      </div>
      <p className="text-ink-dim font-mono text-xs">
        {t.stats(info.referred, info.qualified)}
      </p>
      {info.boostMon > 0 ? (
        <p className="text-spawn font-mono text-xs">
          {t.boost(info.boostMon, info.maxBoostMon)}
          {info.boostEndsAt
            ? `. ${t.until(
                new Date(info.boostEndsAt).toLocaleString(
                  locale === "es" ? "es-MX" : "en-US",
                  { dateStyle: "short", timeStyle: "short" },
                ),
              )}`
            : ""}
        </p>
      ) : null}
    </Panel>
  );
}

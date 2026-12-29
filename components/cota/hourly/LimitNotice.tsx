"use client";

// One line on the Cota hub about the limit this phone signed: that it is over
// and where the next one is signed, or that it ends within a day. Silent when
// the limit is fine, when there is none, and when Mandate cannot be read.

import { useEffect, useState } from "react";
import { getNewerLimit, getStatus, load } from "@/lib/cota/hourly/client";
import {
  limitOver,
  limitState,
  momentLabel,
  SIGN_HREF,
  type LimitState,
} from "@/lib/cota/hourly/limit";

const T = {
  en: {
    ended: (when: string) => `Your trading limit ended on ${when}`,
    inactive: "Your trading limit is no longer active",
    ending: (when: string) => `Your trading limit ends on ${when}`,
    overBody: "Nothing trades until you sign a new one.",
    endingBody: "You can sign a new one once it ends.",
    sign: "Sign a new limit",
  },
  es: {
    ended: (when: string) => `Tu límite para operar terminó el ${when}`,
    inactive: "Tu límite para operar ya no está activo",
    ending: (when: string) => `Tu límite para operar termina el ${when}`,
    overBody: "Nada opera hasta que firmes uno nuevo.",
    endingBody: "Puedes firmar uno nuevo cuando termine.",
    sign: "Firmar un límite nuevo",
  },
} as const;

interface Found {
  wallet: string;
  state: LimitState;
  endsS: number;
}

export function LimitNotice({
  wallet,
  lang,
}: {
  wallet: string;
  lang: "en" | "es";
}) {
  const t = T[lang];
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    const digest = load(wallet).digest;
    if (!digest) return;
    let alive = true;
    void (async () => {
      const status = await getStatus(digest);
      const state = limitState(status, Date.now());
      if (state === null) return;
      // A newer limit signed on another phone makes this one's end old news.
      if (limitOver(state) && (await getNewerLimit(digest))) return;
      if (alive) setFound({ wallet, state, endsS: status.mandate.not_after });
    })().catch(() => {});
    return () => {
      alive = false;
    };
  }, [wallet]);

  if (!found || found.wallet !== wallet || found.state === "active")
    return null;
  const when = momentLabel(found.endsS, lang);
  const over = limitOver(found.state);
  return (
    <div
      role="status"
      data-testid="limit-notice"
      className="border-hull-line space-y-2 rounded-2xl border p-3"
    >
      <p className="text-ink text-sm font-semibold">
        {found.state === "ended"
          ? t.ended(when)
          : found.state === "inactive"
            ? t.inactive
            : t.ending(when)}
      </p>
      <p className="text-ink-dim text-xs leading-snug">
        {over ? t.overBody : t.endingBody}
      </p>
      {over && (
        <a
          href={SIGN_HREF}
          className="border-phosphor text-phosphor flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-base font-semibold"
        >
          {t.sign}
        </a>
      )}
    </div>
  );
}

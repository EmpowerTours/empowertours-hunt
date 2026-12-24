"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import { Disclosure, Panel } from "@/components/ui/primitives";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { LeashHistory } from "@/components/cota/LeashHistory";

// ---------------------------------------------------------------------------
// The Cota hub.
//
// This page used to be a form: a hunter typed their own limits and signed a
// Perpl "leash". Perpl closed, and on Hyperliquid the limit is signed inside
// the board, with caps fixed on the server (lib/cota/hourly/mandate.ts) and
// only the daily loss chosen. So the form is gone and the hub is what it was
// already becoming: one door to the board, and the list of everything else.
//
// The leashes signed on Perpl stay readable below as a record.
// ---------------------------------------------------------------------------

/**
 * The "All the steps" list on the Cota hub.
 *
 * One flat stack of twelve identical centred buttons became three labelled
 * groups of left-aligned rows, with one arrow per row on the right.
 * Funding and signing limits are the Hyperliquid screens (they open the board).
 */
function CotaSteps({ lang }: { lang: "es" | "en" }) {
  const es = lang === "es";
  const groups: {
    label: string;
    items: {
      href: string;
      title: string;
      sub?: string;
      warn?: string;
    }[];
  }[] = [
    {
      label: es ? "Jugar y operar" : "Play and trade",
      items: [
        {
          href: "/cota/hourly",
          title: es ? "Tablero por hora" : "Hourly board",
          sub: es ? "Operaciones reales de BTC" : "Real BTC trades",
        },
        {
          href: "/cota/deposit",
          title: es
            ? "Fondear tu cuenta de trading"
            : "Fund your trading account",
          sub: es
            ? "USDC desde Base, Arbitrum, Ethereum o Monad"
            : "USDC from Base, Arbitrum, Ethereum or Monad",
        },
        {
          href: "/cota/enroll",
          title: es ? "Firmar tus límites" : "Sign your limits",
          sub: es ? "Una confirmación con tu passkey" : "One passkey prompt",
        },
        {
          href: "/cota/chips",
          title: "Chip Board",
          sub: es ? "Juega con fichas, gratis" : "Play with chips, free",
        },
        {
          href: "/cota/spot",
          title: "Spot: MON ↔ USDC",
          sub: es
            ? "En Kuru, directo desde tu wallet"
            : "On Kuru's order book, straight from your wallet",
          warn: es
            ? "Dinero real — esto no es práctica"
            : "Real money — this is not practice",
        },
      ],
    },
    {
      label: es ? "AUSD y ahorros" : "AUSD and savings",
      items: [
        {
          href: "/cota/save",
          title: es ? "Guardar AUSD o USDC" : "Save AUSD or USDC",
          sub: es ? "Gana intereses en Aave" : "Earn interest on Aave",
        },
        {
          href: "/cota/swap",
          title: es ? "Cambiar MON cazado → AUSD" : "Swap hunted MON → AUSD",
        },
        {
          href: "/cota/swap/usdc",
          title: es ? "Cambiar USDC → AUSD" : "Swap USDC → AUSD",
        },
        {
          href: "/cota/bridge",
          title: es
            ? "Traer AUSD de otra red"
            : "Bring AUSD from another chain",
        },
        {
          href: "/cota/onramp",
          title: es ? "Fondear desde cualquier red" : "Fund from any chain",
        },
      ],
    },
    {
      label: es ? "Tus resultados" : "Your results",
      items: [
        {
          href: "/cota/history",
          title: es ? "Ver mis resultados" : "See my results",
        },
        {
          href: "/cota/leaderboard",
          title: es ? "MON movido esta semana" : "MON moved this week",
        },
      ],
    },
  ];
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.label}>
          <h3 className="text-ink-faint mb-1.5 px-1 font-mono text-[10px] tracking-[0.16em] uppercase">
            {g.label}
          </h3>
          <ul className="border-hull-line divide-hull-line divide-y overflow-hidden rounded-2xl border">
            {g.items.map((it) => (
              <li key={it.href}>
                <a
                  href={it.href}
                  className="hover:bg-hull-2/40 active:bg-hull-2/60 flex min-h-12 items-center justify-between gap-3 px-4 py-2.5"
                >
                  <span className="min-w-0">
                    <span className="text-ink block text-sm font-medium">
                      {it.title}
                    </span>
                    {it.sub ? (
                      <span className="text-ink-faint mt-0.5 block text-xs leading-snug">
                        {it.sub}
                      </span>
                    ) : null}
                    {it.warn ? (
                      <span className="mt-0.5 block text-xs font-semibold text-amber-400">
                        {it.warn}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className="text-ink-faint shrink-0 text-base"
                    aria-hidden
                  >
                    →
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default function CotaPage() {
  const auth = useAuthSlot();
  const t = useTranslations("cota");
  // The read-back carries both languages per line; the active locale picks one.
  const lang = useLocale() === "es" ? "es" : "en";
  // The way to the game, which is NOT always a same-origin path.
  //
  // lib/host.ts redirects every /hunt route on the cota.* host back to /cota,
  // so a relative link is a loop there. It was previously hidden for that
  // reason, and that left the installed app — whose WebView is pinned to
  // cota.empowertours.xyz — with no reachable route into the game at all.
  //
  // So on cota.* the link crosses to the hunt host, which serves BOTH doors.
  // The hostname is rewritten rather than hardcoded so preview and staging
  // deploys point at their own sibling instead of production.
  //
  // Crossing origins is safe for the wallet: the relying-party id is the parent
  // empowertours.xyz (lib/auth/passkey.ts PARENT_RP_IDS), so the same passkey
  // yields the same PRF bytes and the same wallet on either host. The session
  // cookie is host-only and deliberately stays that way — giving it
  // Domain=empowertours.xyz would hand it to every sibling app, Regalo
  // included — so the first crossing costs one sign-in tap, not a new wallet.
  //
  // Null until mounted, to avoid a hydration mismatch on a client-only value.
  const [huntHref, setHuntHref] = useState<string | null>(null);
  useEffect(() => {
    // Past a microtask so this isn't the synchronous set-state-in-effect the
    // lint forbids; runs right after mount to read the client-only hostname.
    void Promise.resolve().then(() => {
      const host = window.location.hostname;
      setHuntHref(
        host.startsWith("cota.")
          ? `${window.location.protocol}//hunt.${host.slice("cota.".length)}/hunt`
          : "/hunt",
      );
    });
  }, []);
  const crossesHost = huntHref !== null && huntHref.startsWith("http");
  return (
    <main className="safe-top safe-bottom mx-auto w-full max-w-lg space-y-4 p-4 pb-24">
      {/* Came from the game: a slim way back, unchanged. */}
      {huntHref !== null && !crossesHost && (
        <Link
          href={huntHref}
          className="text-ink-dim inline-flex items-center gap-1 text-sm"
        >
          ← {lang === "es" ? "Volver a cazar" : "Back to hunting"}
        </Link>
      )}
      {/* Arrived straight at the trading floor — the installed app opens here,
          so this is the only door to the game and it is sized like one. A plain
          anchor, not next/link: this leaves the origin, and the WebView is
          allowed to follow it because hunt.empowertours.xyz is in
          `allowNavigation` (mobile/capacitor.config.ts). */}
      {crossesHost && (
        <a
          href={huntHref}
          className="border-phosphor/40 bg-hull active:bg-hull-2 flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl border-2 px-5"
        >
          <span>
            <span className="text-ink block text-base font-semibold">
              {lang === "es" ? "Caza MON de verdad" : "Hunt for real MON"}
            </span>
            <span className="text-ink-dim block text-xs leading-snug">
              {lang === "es"
                ? "Premios escondidos cerca de ti. Mismo monedero."
                : "Rewards hidden near you. Same wallet."}
            </span>
          </span>
          <span className="text-phosphor shrink-0 text-xl" aria-hidden>
            →
          </span>
        </a>
      )}
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-ink text-2xl font-semibold">{t("title")}</h1>
          <p className="text-ink-dim mt-1 text-sm leading-snug">{t("lede")}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <LanguageSwitch />
        </div>
      </header>

      {/* Every destination, behind one disclosure.
          These links are each a real step and they were each a button on the
          front of this page. They are grouped by what they are for. */}
      <Disclosure
        title={lang === "es" ? "Todos los pasos" : "All the steps"}
        sub={
          lang === "es"
            ? "Tableros, spot, AUSD y resultados"
            : "Boards, spot, AUSD and results"
        }
      >
        <CotaSteps lang={lang === "es" ? "es" : "en"} />
      </Disclosure>

      {auth.status !== "signed-in" ? (
        <Panel className="space-y-3">
          <p className="text-ink text-sm">{t("signInBody")}</p>
          <SignInPrompt label={t("signIn")} />
        </Panel>
      ) : (
        <Panel className="space-y-3">
          <h2 className="text-ink text-lg font-semibold">
            {lang === "es" ? "Opera en Hyperliquid" : "Trade on Hyperliquid"}
          </h2>
          <p className="text-ink-dim text-sm leading-snug">
            {lang === "es"
              ? "Fondea con USDC, firma tus límites una vez con tu passkey, y cada jugada es una operación real de BTC. Ninguna operación puede pasar de lo que firmaste."
              : "Fund with USDC, sign your limits once with your passkey, and each pick is one real BTC trade. No trade can go past what you signed."}
          </p>
          <a
            href="/cota/trade"
            className="bg-phosphor text-void flex min-h-14 w-full items-center justify-center rounded-2xl px-5 text-lg font-semibold"
          >
            {lang === "es" ? "Abrir el tablero →" : "Open the board →"}
          </a>
          <a
            href="/cota/risk"
            className="text-ink-dim block text-center text-sm underline underline-offset-4"
          >
            {lang === "es" ? "Ver mi riesgo ahora" : "See my risk right now"}
          </a>
          <a
            href="/cota/agent"
            className="text-ink-dim block text-center text-sm underline underline-offset-4"
          >
            {lang === "es" ? "Dejar que opere por mí" : "Let it trade for me"}
          </a>
        </Panel>
      )}

      {/* Past Perpl leashes, folded. A record, not a next action. */}
      {auth.status === "signed-in" && (
        <Disclosure
          title={lang === "es" ? "Tus correas en Perpl" : "Your Perpl leashes"}
          sub={
            lang === "es"
              ? "Lo que firmaste antes de que Perpl cerrara"
              : "What you signed before Perpl closed"
          }
        >
          <LeashHistory lang={lang === "es" ? "es" : "en"} />
        </Disclosure>
      )}

      {/* Always here, not only after a failure.
          /diag was reachable from the sign-in prompt's error state, which meant
          it vanished the moment sign-in started working — and the first thing
          anyone needs AFTER a successful sign-in on a new device is the wallet
          address, to check it matches the browser's. A diagnostic you can only
          reach by failing is the wrong shape. The app has no address bar, so a
          quiet footer link is the whole route. */}
      <a
        href="/diag"
        className="text-ink-faint hover:text-ink-dim block pt-2 text-center text-xs underline underline-offset-4"
      >
        {lang === "es" ? "Diagnóstico y dirección" : "Diagnostics & address"}
      </a>
    </main>
  );
}

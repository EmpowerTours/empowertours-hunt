"use client";

import {
  RealMoneyClosedNotice,
  useRealMoneyAccess,
} from "@/components/cota/RealMoneyAccess";

import Link from "next/link";
import { PerplSunsetNotice } from "@/components/cota/PerplSunsetNotice";
import { PERPL_CLOSED_TO_NEW_ORDERS } from "@/lib/cota/sunset";
import { trackActivation, trackCoreAction } from "@/components/analytics/track";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import {
  Button,
  Disclosure,
  Note,
  Panel,
  Pill,
} from "@/components/ui/primitives";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { OneClickPanel } from "@/components/cota/OneClickPanel";
import { LeashHistory } from "@/components/cota/LeashHistory";
import { readback } from "@/lib/cota/readback";
import { leverageX100, LossyScaleError, usdE6 } from "@/lib/cota/scale";
import { newBrowserNonce, signAndAnchorCota } from "@/lib/cota/sign";
import type { CotaMessage } from "@/lib/cota/typedData";

// ---------------------------------------------------------------------------
// Signing a Cota.
//
// The screen is built around the read-back, not the form. A player agreeing to
// what software may do on their behalf needs to see the agreement in sentences
// before the passkey prompt — the inputs are just how the sentences get their
// numbers, and they are the less important half of this page.
//
// Spanish first. The audience is Guerrero, and a financial limit read in a
// second language is a limit somebody half-understood.
// ---------------------------------------------------------------------------

interface Market {
  market: string;
  midUsdE6: string;
}

/**
 * Defaults chosen to be small.
 *
 * A player who signs without touching anything should end up with a bound that
 * cannot hurt them. Generous defaults on a screen most people will not read
 * carefully would make the ceiling a formality.
 */
const DEFAULTS = {
  maxNotional: 50,
  maxLeverage: 2,
  maxDailyLoss: 10,
  maxTradesPerDay: 5,
  days: 30,
};

// A live leash smaller than this can never place a fillable order: a MON market
// order under ~$3 comes back TakerOrderSettlementFailed (chain-verified — a $1
// order filled 0, a $3 order filled fully). Signing one wastes a real signature
// and, if anchored, real gas on a leash that authorises nothing tradable. The
// app refuses it rather than leaving the check to someone reading the database.
const MIN_LIVE_NOTIONAL_USD = 3;

function Field({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  suffix?: string;
}) {
  // A local string buffer, not the numeric value, drives the input. type=number
  // with a numeric controlled value made "50" → clear → "0" sticky, so typing
  // 10 read as "010" and stored $1. A decimal text field over a sanitized
  // string clears and retypes cleanly. The parent seeds these once and never
  // changes them externally, so no value→buffer sync is needed.
  const [buf, setBuf] = useState(String(value));
  return (
    <label className="block">
      <span className="text-ink-dim font-mono text-xs tracking-[0.14em] uppercase">
        {label}
      </span>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          inputMode="decimal"
          value={buf}
          onChange={(e) => {
            const cleaned = e.target.value.replace(/[^0-9.]/g, "");
            setBuf(cleaned);
            onChange(cleaned === "" || cleaned === "." ? 0 : Number(cleaned));
          }}
          className="border-hull-line bg-hull-2 text-ink min-h-14 w-full rounded-2xl border-2 px-4 text-lg tabular-nums"
        />
        {suffix ? (
          <span className="text-ink-faint w-8 shrink-0 text-lg">{suffix}</span>
        ) : null}
      </div>
    </label>
  );
}

export default function CotaPage() {
  const auth = useAuthSlot();
  const t = useTranslations("cota");
  // The read-back carries both languages per line; the active locale picks one.
  const lang = useLocale() === "es" ? "es" : "en";
  // Founder-only real money (lib/cota/real-money.ts). Closed: the one-click
  // panel is replaced by the notice and signing a leash is disabled.
  const realMoney = useRealMoneyAccess();

  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [marketsFailed, setMarketsFailed] = useState(false);
  const [market, setMarket] = useState<string | null>(null);

  const [maxNotional, setMaxNotional] = useState(DEFAULTS.maxNotional);
  const [maxLeverage, setMaxLeverage] = useState(DEFAULTS.maxLeverage);
  const [maxDailyLoss, setMaxDailyLoss] = useState(DEFAULTS.maxDailyLoss);
  const [maxTrades, setMaxTrades] = useState(DEFAULTS.maxTradesPerDay);
  const [days, setDays] = useState(DEFAULTS.days);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signedDigest, setSignedDigest] = useState<string | null>(null);
  // Monad tx that anchored the leash to AuditAnchorV2, once it lands. Null while
  // un-anchored (anchoring is a separate act that can be off or can fail).
  const [anchorTx, setAnchorTx] = useState<string | null>(null);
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
  // PRACTICE MODE IS GONE. It never was a sandbox: it signed the same message
  // with the same real passkey, posted the same body to the same table, and
  // differed only in skipping the on-chain anchor. Nothing on the row recorded
  // which mode it came from, so the leash history correctly showed real
  // leashes to someone who believed they were practising. The paper-trading
  // simulator that lived at /cota/practice has been removed too.

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/cota/markets");
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { markets: Market[] };
        if (!live) return;
        setMarkets(body.markets);
        setMarket((m) => m ?? body.markets[0]?.market ?? null);
      } catch {
        if (live) setMarketsFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  /**
   * The ceilings, and nothing that depends on a clock.
   *
   * Returns null when any field cannot be represented exactly — scale.ts throws
   * rather than rounding, and a ceiling that was quietly rounded is a ceiling
   * nobody agreed to. The sign button stays disabled instead.
   */
  const ceilings = useMemo(() => {
    if (market === null) return null;
    try {
      return {
        venue: "perpl" as const,
        markets: [market],
        maxNotionalUsdE6: usdE6(maxNotional, "maxNotional"),
        maxLeverageX100: leverageX100(maxLeverage, "maxLeverage"),
        maxDailyLossUsdE6: usdE6(maxDailyLoss, "maxDailyLoss"),
        maxTradesPerDay: Math.floor(maxTrades),
      };
    } catch (err) {
      if (err instanceof LossyScaleError) return null;
      throw err;
    }
  }, [market, maxNotional, maxLeverage, maxDailyLoss, maxTrades]);

  const durationDays = Math.max(1, Math.floor(days));
  const durationSeconds = BigInt(durationDays) * 86_400n;

  /**
   * The expiry reads as a duration, not a date.
   *
   * Before a signature exists there is no absolute date to show: the window
   * starts when the player signs. A date computed at page load would print a
   * promise slightly different from the one actually signed.
   */
  const lines = useMemo(
    () =>
      ceilings
        ? readback(ceilings, { kind: "afterSigning", days: durationDays })
        : [],
    [ceilings, durationDays],
  );

  const onSign = useCallback(async () => {
    if (ceilings === null) return;
    setBusy(true);
    setError(null);
    try {
      // Clock and nonce read HERE, not during render: clientTs must be inside
      // the skew window when the signature is made, and the nonce is
      // single-use per signature.
      const now = BigInt(Math.floor(Date.now() / 1000));
      const message: CotaMessage = {
        ...ceilings,
        notBefore: now,
        notAfter: now + durationSeconds,
        clientTs: now,
        nonce: newBrowserNonce(),
      };
      // Anchoring always happens: it costs gas and makes a real trading
      // authorisation independently verifiable, and every leash signed here is
      // now a real one.
      const signed = await signAndAnchorCota(message);
      const signature: `0x${string}` = signed.signature;
      const anchorTxHash: string | null = signed.anchorTxHash;
      const res = await fetch("/api/cota", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          venue: message.venue,
          markets: message.markets,
          maxNotionalUsdE6: message.maxNotionalUsdE6.toString(),
          maxLeverageX100: message.maxLeverageX100.toString(),
          maxDailyLossUsdE6: message.maxDailyLossUsdE6.toString(),
          maxTradesPerDay: message.maxTradesPerDay,
          notBefore: message.notBefore.toString(),
          notAfter: message.notAfter.toString(),
          clientTs: message.clientTs.toString(),
          nonce: message.nonce,
          signature,
          ...(anchorTxHash ? { anchorTxHash } : {}),
        }),
      });
      const body = (await res.json()) as {
        cota?: { digest: string; anchorTxHash?: string | null };
        // Decided by the server against this player's own rows — the browser
        // cannot know whether a second device already signed one.
        isFirstLeash?: boolean;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? String(res.status));
      setSignedDigest(body.cota?.digest ?? null);
      // Prefer the server-verified hash; fall back to what we anchored.
      setAnchorTx(body.cota?.anchorTxHash ?? anchorTxHash ?? null);
      // Signing a leash IS the core job this product exists for, so it is the
      // activation event — but only the FIRST one, and only the server knows
      // which that is. `anchored` is a boolean, not the hash: whether the
      // on-chain record exists is the interesting fact, and the hash itself
      // would be a unique per-user identifier.
      if (body.isFirstLeash === true) trackActivation("leash_signed");
      trackCoreAction("leash_signed", {
        anchored: (body.cota?.anchorTxHash ?? anchorTxHash) !== null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed");
    } finally {
      setBusy(false);
    }
  }, [ceilings, durationSeconds]);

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

      {/* The banner that used to sit here said "trade real AUSD under your
          signed leash, needs a funded Perpl account". The panel below now says
          both, with the hunter's actual numbers instead of a general warning —
          and a general warning above a specific one is read as neither. */}
      {/* The one control. Everything else on this page is now behind it. */}
      {PERPL_CLOSED_TO_NEW_ORDERS ? (
        <PerplSunsetNotice lang={lang} />
      ) : realMoney === "closed" ? (
        <RealMoneyClosedNotice />
      ) : realMoney === "loading" ? null : (
        <OneClickPanel lang={lang} />
      )}

      {/* Every destination, behind one disclosure.
          These eleven links are each a real step and they were each a button
          on the front of this page, which asked a hunter who had just walked
          to a cache to work out which four applied to them. The panel above
          answers that for them; this is where it stays reachable for anyone
          who wants a particular step on purpose. */}
      <Disclosure
        title={lang === "es" ? "Todos los pasos" : "All the steps"}
        sub={
          lang === "es"
            ? "Cambiar, puentear, depositar, operar, riesgo, resultados"
            : "Swap, bridge, deposit, trade, risk, results"
        }
      >
        {/* The path to AUSD; two ways, by where your money already is. */}
        <div className="grid gap-2">
          <a
            href="/cota/swap"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Cambiar MON cazado → AUSD →"
              : "Swap hunted MON → AUSD →"}
          </a>
          <a
            href="/cota/bridge"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Traer AUSD de otra red (puente) →"
              : "Bring AUSD from another chain →"}
          </a>
          {/* The door for money that is on neither Monad nor a chain we bridge
              AUSD from. One address, any chain, no wallet to connect — it lands
              USDC, so it feeds /cota/swap rather than replacing it. */}
          {/* The other half of the on-ramp. A hunter who funded through Aurora
              holds USDC, not MON, so the MON swap above is the wrong door for
              them — it answers "you have no MON". */}
          <a
            href="/cota/swap/usdc"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es" ? "Cambiar USDC → AUSD →" : "Swap USDC → AUSD →"}
          </a>
          <a
            href="/cota/onramp"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Fondear desde cualquier red →"
              : "Fund from any chain →"}
          </a>
          {/* Once you hold AUSD, this opens the Perpl account. It must run
                before enrolling a key — enrollment 404s without an account. */}
          <a
            href="/cota/deposit"
            className="bg-phosphor/10 border-phosphor/40 text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Fondear cuenta Perpl (depositar AUSD) →"
              : "Fund Perpl account (deposit AUSD) →"}
          </a>
          <a
            href="/cota/trade"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Operar bajo tu correa →"
              : "Trade under your leash →"}
          </a>
          {/* Exposure. Only meaningful once there is a Perpl position, so it
                lives inside the live block — but it had no link at all until
                now, which made a whole screen unreachable. */}
          <a
            href="/cota/risk"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "Ver mi riesgo y exposición →"
              : "See my risk and exposure →"}
          </a>
          {/* Results. Deliberately NOT inside anything conditional on a live
              leash: the hunter asking what they made is usually the one whose
              position is closed and whose leash has expired, which is the exact
              state that makes the risk screen say nothing. */}
          <a
            href="/cota/history"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es" ? "Ver mis resultados →" : "See my results →"}
          </a>
          {/* MON moved. Outside any leash condition for the same reason results
              are: it counts spot trades too, which need no leash, no Perpl
              account and no AUSD — so gating it behind the live block would hide
              it from the hunters most likely to be on it. */}
          <a
            href="/cota/leaderboard"
            className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
          >
            {lang === "es"
              ? "MON movido esta semana →"
              : "MON moved this week →"}
          </a>
        </div>

        {/* Chip Board: the free play-chip game. Outside every leash or live-money
            condition — it needs no AUSD, no Perpl account and no wallet action,
            so anyone who opens Cota can play it. */}
        <a
          href="/cota/chips"
          className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
        >
          {lang === "es"
            ? "Chip Board: juega con fichas, gratis →"
            : "Chip Board: play with chips, free →"}
        </a>

        {/* Hourly board: one pick is one real BTC trade on Hyperliquid. The
            screen itself says who may open trades (allowlist and country); the
            server refuses everyone else. */}
        <a
          href="/cota/hourly"
          className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
        >
          {lang === "es"
            ? "Tablero por hora: operaciones reales de BTC →"
            : "Hourly board: real BTC trades →"}
        </a>

        {/* Spot sits apart from the Perpl ladder, deliberately.
            Everything above is the Perpl ladder: get AUSD, fund an account,
            enrol a key, trade under a leash. Spot needs none of it — no AUSD, no
            Perpl account, no leash, just the wallet the passkey already derived.
            Putting it inside the live block would have hidden it behind a toggle
            that defaults to "practice", from exactly the hunter it is for: one
            who wants out of MON, or into it, without any of the machinery. It
            was unreachable from here until now for that reason. */}
        <a
          href="/cota/spot"
          className="border-hull-line text-ink flex min-h-14 w-full flex-col items-center justify-center rounded-2xl border px-5 py-2 text-sm font-medium"
        >
          <span>
            {lang === "es"
              ? "Spot: MON ↔ USDC en el libro de Kuru →"
              : "Spot: MON ↔ USDC on Kuru's order book →"}
          </span>
          <span className="text-ink-faint text-xs font-normal">
            {lang === "es"
              ? "Sin cuenta Perpl, sin AUSD — solo tu wallet"
              : "No Perpl account, no AUSD — just your wallet"}
          </span>
          {/* Says REAL, and says it here rather than on the spot page itself.
              Added when a practice mode existed and this card could render
              directly beneath a "Practice with fake money" notice. That mode is
              gone, but the warning stays: the sublabel above sells the card on
              needing no account and no AUSD, which reads as low stakes, and this
              is the one control on the page that spends actual MON on a live
              order book. */}
          <span className="mt-1 text-xs font-semibold text-amber-400">
            {lang === "es"
              ? "Dinero real — esto no es práctica"
              : "Real money — this is not practice"}
          </span>
        </a>
      </Disclosure>

      {auth.status !== "signed-in" ? (
        <Panel className="space-y-3">
          <p className="text-ink text-sm">{t("signInBody")}</p>
          <SignInPrompt label={t("signIn")} />
        </Panel>
      ) : signedDigest !== null ? (
        <Panel className="space-y-3">
          <Pill color="#4ade80">{t("signed")}</Pill>
          <p className="text-ink text-sm">{t("signedBody")}</p>
          <p className="text-ink-faint font-mono text-[11px] break-all">
            {signedDigest}
          </p>
          {anchorTx ? (
            <a
              href={`https://monadscan.com/tx/${anchorTx}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#4ade80] underline"
            >
              {lang === "es"
                ? "Anclado en Monad ✓ ver tx"
                : "Anchored on Monad ✓ view tx"}
            </a>
          ) : (
            <p className="text-ink-faint text-[11px]">
              {lang === "es"
                ? "Firmado y verificable. Anclaje on-chain pendiente."
                : "Signed and verifiable. On-chain anchor pending."}
            </p>
          )}
          <Button
            tone="ghost"
            onClick={() => {
              setSignedDigest(null);
              setAnchorTx(null);
            }}
          >
            {t("another")}
          </Button>
          {/* One door. The paper simulator is deliberately NOT linked: offering
              "try it with fake money" next to a real-money product taught
              people the two were interchangeable, and a tester's wallet showed
              "Práctica" while they were looking at live balances. The route
              still exists for internal use; nothing in the product points at
              it. */}
          <a
            href="/cota/enroll"
            className="bg-phosphor text-void flex min-h-14 w-full items-center justify-center rounded-2xl px-5 text-lg font-semibold"
          >
            {lang === "es" ? "Operar en vivo →" : "Trade live →"}
          </a>
          <p className="text-ink-faint text-center text-xs">
            {lang === "es"
              ? "Necesitas AUSD en tu cuenta de Perpl. Te guiamos para fondearla."
              : "You need AUSD in your Perpl account. We walk you through funding it."}
          </p>
        </Panel>
      ) : (
        <>
          <Disclosure
            title={
              lang === "es"
                ? "Ajustes avanzados: fija tus propios límites"
                : "Advanced: set your own limits"
            }
            sub={
              lang === "es"
                ? "Mercado, tamaño máximo, apalancamiento, pérdida diaria, vigencia"
                : "Market, max size, leverage, daily loss, how long it lasts"
            }
          >
            <Panel className="space-y-4">
              <div>
                <span className="text-ink-dim font-mono text-xs tracking-[0.14em] uppercase">
                  {t("market")}
                </span>
                {marketsFailed ? (
                  <p className="text-alert mt-2 text-sm">{t("noMarkets")}</p>
                ) : markets === null ? (
                  <p className="text-ink-faint mt-2 text-sm">{t("loading")}</p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {markets.map((m) => (
                      <button
                        key={m.market}
                        onClick={() => {
                          setMarket(m.market);
                        }}
                        className={`min-h-12 rounded-2xl border-2 px-4 font-semibold ${
                          market === m.market
                            ? "bg-phosphor text-void border-phosphor"
                            : "border-hull-line text-ink"
                        }`}
                      >
                        {m.market}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <Field
                label={t("size")}
                value={maxNotional}
                onChange={setMaxNotional}
                step={10}
                suffix="$"
              />
              <Field
                label={t("leverage")}
                value={maxLeverage}
                onChange={setMaxLeverage}
                step={0.5}
                min={1}
                suffix="x"
              />
              <Field
                label={t("loss")}
                value={maxDailyLoss}
                onChange={setMaxDailyLoss}
                step={5}
                suffix="$"
              />
              <Field
                label={t("trades")}
                value={maxTrades}
                onChange={setMaxTrades}
                step={1}
              />
              <Field
                label={t("duration")}
                value={days}
                onChange={setDays}
                step={1}
                min={1}
              />
            </Panel>

            <Panel className="space-y-3">
              <h2 className="text-ink-dim font-mono text-xs tracking-[0.14em] uppercase">
                {t("agreement")}
              </h2>
              {ceilings === null ? (
                <p className="text-alert text-sm">{t("badNumber")}</p>
              ) : (
                <ul className="space-y-2.5">
                  {/* Protective clauses first: what bounds the loss is what the
                      player is actually protected by, and a limit buried under a
                      venue name is a disclosure nobody read. */}
                  {[...lines]
                    .sort((a, b) => Number(b.protective) - Number(a.protective))
                    .map((line) => (
                      <li
                        key={line.id}
                        className={`border-l-2 pl-3 text-sm leading-snug ${
                          line.protective
                            ? "border-phosphor text-ink"
                            : "border-hull-line text-ink-dim"
                        }`}
                      >
                        {line[lang]}
                      </li>
                    ))}
                </ul>
              )}
            </Panel>

            {error !== null ? (
              <Note tone="stop" title={t("error")}>
                {error}
              </Note>
            ) : null}

            {maxNotional < MIN_LIVE_NOTIONAL_USD ? (
              <Note tone="warn">
                {lang === "es"
                  ? `En vivo, el tamaño máximo debe ser al menos $${MIN_LIVE_NOTIONAL_USD}. Órdenes más pequeñas no se ejecutan en Perpl.`
                  : `A live leash needs a max size of at least $${MIN_LIVE_NOTIONAL_USD}. Smaller orders won't fill on Perpl.`}
              </Note>
            ) : null}
            <Button
              onClick={() => void onSign()}
              disabled={
                realMoney !== "open" ||
                busy ||
                ceilings === null ||
                maxNotional < MIN_LIVE_NOTIONAL_USD
              }
            >
              {busy ? t("signing") : t("sign")}
            </Button>
          </Disclosure>
        </>
      )}

      {/* Past leashes, folded. Worth keeping — a hunter checking what they
          authorised, and a judge checking the same, both need it — but it is a
          record, not a next action, and it was rendering in full on the front
          of the page under the one button that replaced the need to read it. */}
      {auth.status === "signed-in" && (
        <Disclosure
          title={lang === "es" ? "Tus correas" : "Your leashes"}
          sub={
            lang === "es"
              ? "Lo que has firmado, y lo que cada una permite"
              : "What you have signed, and what each one allows"
          }
        >
          <LeashHistory
            lang={lang === "es" ? "es" : "en"}
            refreshKey={signedDigest}
          />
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

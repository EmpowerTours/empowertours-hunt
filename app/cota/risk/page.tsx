"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import { Note, Panel } from "@/components/ui/primitives";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import {
  getRisk,
  getStatus,
  load,
  type Status,
} from "@/lib/cota/hourly/client";
import {
  limitOver,
  limitState,
  SIGN_HREF,
  type LimitState,
} from "@/lib/cota/hourly/limit";
import type { Risk } from "@/lib/cota/hourly/risk";

// ---------------------------------------------------------------------------
// The risk screen. One question: how exposed am I, right now, in numbers I can
// act on. It reads Hyperliquid (this was the Perpl risk screen).
//
// It leads with what selling NOW would leave, not the gain against the mark. A
// hunter cannot sell at the mark: they sell into the bids, having already paid
// a fee to open and paying one more to leave. Leading with the mark number
// would be the prettier lie.
//
// It shows a liquidation price, because Hyperliquid states one for each
// position. When it gives none, the row says so instead of showing a guess.
//
// The limit section comes from Mandate and needs the limit's id, which is kept
// on the phone that signed it. On another device that section says so.
// ---------------------------------------------------------------------------

type Lang = "es" | "en";

const T = {
  es: {
    title: "Riesgo",
    lede: "Tu exposición ahora mismo, leída de Hyperliquid.",
    signIn: "Inicia sesión",
    flat: "Sin posición abierta.",
    loading: "Leyendo tu exposición desde Hyperliquid…",
    failed:
      "No se pudo leer Hyperliquid ahora. Esto no significa que no tengas posición.",
    closeNow: "Si vendes ahora",
    closeNote:
      "Neto: el precio real de salida, menos las comisiones ya pagadas y la de salir.",
    closeUnknown: "No se pudo calcular ahora.",
    markPnl: "Contra el precio medio",
    markNote: "Lo que muestran otros paneles. No es lo que recibes.",
    position: "Posición",
    long: "Compra",
    short: "Venta",
    entry: "Entrada",
    exitAt: "Saldrías a",
    liq: "Precio de liquidación",
    liqNone: "Hyperliquid no da uno",
    held: "Se vende sola en",
    limitUse: "Uso de tu límite",
    notional: "Abierto ahora",
    trades: "Operaciones hoy",
    loss: "Pérdida hoy",
    limitElsewhere:
      "Tu límite se guarda en el teléfono donde lo firmaste. Ábrelo ahí para ver cuánto llevas usado.",
    limitStopped: "Este límite ya no está activo.",
    limitEnded: "Este límite ya terminó.",
    signNew: "Firmar un límite nuevo →",
    account: "Cuenta en Hyperliquid",
    value: "Valor de la cuenta",
    free: "Libre para retirar",
    back: "Cota",
    results: "Ver lo que han dado mis operaciones →",
    board: "Ir al tablero →",
  },
  en: {
    title: "Risk",
    lede: "Your exposure right now, read from Hyperliquid.",
    signIn: "Sign in",
    flat: "No open position.",
    loading: "Reading your exposure from Hyperliquid…",
    failed:
      "Could not read Hyperliquid right now. That does not mean you have no position.",
    closeNow: "If you sell now",
    closeNote:
      "Net: the real exit price, less the fees already paid and the fee to leave.",
    closeUnknown: "Could not be worked out right now.",
    markPnl: "Against the mark",
    markNote: "What other dashboards show. It is not what you receive.",
    position: "Position",
    long: "Long",
    short: "Short",
    entry: "Entry",
    exitAt: "You would exit at",
    liq: "Liquidation price",
    liqNone: "Hyperliquid gives none",
    held: "Sells itself at",
    limitUse: "Your limit, used",
    notional: "Open now",
    trades: "Trades today",
    loss: "Loss today",
    limitElsewhere:
      "Your limit is kept on the phone you signed it with. Open this there to see how much of it is used.",
    limitStopped: "This limit is no longer active.",
    limitEnded: "This limit has ended.",
    signNew: "Sign a new limit →",
    account: "Hyperliquid account",
    value: "Account value",
    free: "Free to withdraw",
    back: "Cota",
    results: "See what my trades made →",
    board: "Go to the board →",
  },
} as const;

function Bar({ used, cap }: { used: number | null; cap: number }) {
  // An unknown is not a zero. A bar drawn at 0% for a number we could not read
  // says "plenty of room" when the truth is "we don't know".
  if (used === null) {
    return <div className="bg-alert/30 h-1.5 w-full rounded-full" />;
  }
  const pct = cap <= 0 ? 0 : Math.min(100, (used / cap) * 100);
  return (
    <div className="bg-hull-line h-1.5 w-full overflow-hidden rounded-full">
      <div
        className={pct > 90 ? "bg-alert h-full" : "bg-phosphor h-full"}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function Use({
  label,
  used,
  cap,
  dp,
}: {
  label: string;
  used: number | null;
  cap: number | null;
  dp: number;
}) {
  if (cap === null) return null;
  return (
    <div className="space-y-1">
      <div className="text-ink-dim flex justify-between text-xs">
        <span>{label}</span>
        <span className="font-mono">
          {used === null ? "—" : used.toFixed(dp)} / {cap}
        </span>
      </div>
      <Bar used={used} cap={cap} />
    </div>
  );
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const price = (v: number) =>
  v.toLocaleString("en-US", { maximumFractionDigits: v >= 100 ? 1 : 6 });
const signed = (v: number, dp = 4) => `${v >= 0 ? "+" : ""}${v.toFixed(dp)}`;

type Reading = Risk | "failed" | null;

export default function RiskPage() {
  const lang: Lang = useLocale() === "es" ? "es" : "en";
  const t = T[lang];
  const auth = useAuthSlot();
  const wallet = auth.status === "signed-in" ? auth.walletAddress : null;
  const [risk, setRisk] = useState<Reading>(null);
  const [status, setStatus] = useState<Status | null>(null);
  // Judged when the status is read, so it cannot go stale between reads.
  const [limit, setLimit] = useState<LimitState | null>(null);
  const [hasLimit, setHasLimit] = useState<boolean | null>(null);

  useEffect(() => {
    if (!wallet) return;
    let live = true;
    const tick = () => {
      getRisk()
        .then((r) => live && setRisk(r))
        // Keep the last reading. Blanking the screen on a dropped request
        // tells a hunter their exposure is gone, which is the worst thing this
        // page could say untruthfully. Only a first read that fails says so.
        .catch(() => live && setRisk((prev) => prev ?? "failed"));
      const digest = load(wallet).digest;
      if (live) setHasLimit(Boolean(digest));
      if (digest)
        getStatus(digest)
          .then((s) => {
            if (!live) return;
            setStatus(s);
            setLimit(limitState(s, Date.now()));
          })
          .catch(() => {});
    };
    tick();
    const id = window.setInterval(tick, 8000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [wallet]);

  const positions = risk && risk !== "failed" ? risk.positions : [];

  return (
    <main className="safe-top safe-bottom text-ink mx-auto flex min-h-dvh max-w-md flex-col gap-4 px-4 py-6">
      <a href="/cota" className="text-ink-dim w-fit text-sm hover:underline">
        ← {t.back}
      </a>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t.title}</h1>
          <p className="text-ink-dim mt-1 text-sm">{t.lede}</p>
        </div>
        <LanguageSwitch className="shrink-0" />
      </header>

      {!wallet ? (
        <Panel>
          <SignInPrompt label={t.signIn} />
        </Panel>
      ) : risk === null ? (
        /* LOADING IS NOT "NO POSITION". Until the first read resolves the
           screen says it is reading, never that there is nothing. */
        <Panel>
          <p className="text-ink-dim text-sm">{t.loading}</p>
        </Panel>
      ) : risk === "failed" ? (
        <div role="alert">
          <Note tone="warn">{t.failed}</Note>
        </div>
      ) : (
        <>
          {positions.length === 0 && (
            <Panel className="space-y-3">
              <p className="text-ink-dim text-xs tracking-wide uppercase">
                {t.closeNow}
              </p>
              <p className="text-ink-faint text-sm">{t.flat}</p>
              <a
                href="/cota/history"
                className="text-phosphor block text-sm hover:underline"
              >
                {t.results}
              </a>
            </Panel>
          )}

          {positions.map((p) => {
            const c = p.closeNow;
            const order = status?.open_orders.find(
              (o) => o.hold && typeof o.target_price === "number",
            );
            return (
              <div key={p.coin} className="space-y-4">
                <Panel className="space-y-3">
                  <p className="text-ink-dim text-xs tracking-wide uppercase">
                    {t.closeNow} · {p.coin}
                  </p>
                  {c === null ? (
                    <p className="text-ink-faint text-sm">{t.closeUnknown}</p>
                  ) : (
                    <>
                      <p
                        className={`font-mono text-3xl font-bold ${
                          c.netUsd >= 0 ? "text-[#4ade80]" : "text-alert"
                        }`}
                      >
                        {signed(c.netUsd)}
                        <span className="text-ink-dim ml-2 text-base font-normal">
                          {signed(c.netBps, 0)} bps
                        </span>
                      </p>
                      <p className="text-ink-faint text-xs">{t.closeNote}</p>
                    </>
                  )}
                  <div className="border-hull-line text-ink-dim border-t pt-2 text-xs">
                    <div className="flex justify-between">
                      <span>{t.markPnl}</span>
                      <span className="font-mono">{signed(p.markPnlUsd)}</span>
                    </div>
                    <p className="text-ink-faint mt-1">{t.markNote}</p>
                  </div>
                </Panel>

                <Panel className="space-y-1">
                  <p className="text-ink-dim text-xs tracking-wide uppercase">
                    {t.position}
                  </p>
                  <div className="text-ink flex justify-between font-semibold">
                    <span>
                      {p.side === "long" ? t.long : t.short} {p.size} {p.coin}
                    </span>
                    <span className="font-mono text-sm">{p.leverage}x</span>
                  </div>
                  {(
                    [
                      [t.entry, price(p.entry)],
                      [t.exitAt, c ? price(c.exit) : "—"],
                      [
                        t.liq,
                        p.liquidation === null
                          ? t.liqNone
                          : price(p.liquidation),
                      ],
                      ...(order && p.coin === "BTC"
                        ? [
                            [
                              t.held,
                              price(order.target_price as number),
                            ] as const,
                          ]
                        : []),
                    ] as const
                  ).map(([k, v]) => (
                    <div
                      key={k}
                      className="text-ink-dim flex justify-between text-xs"
                    >
                      <span>{k}</span>
                      <span className="font-mono">{v}</span>
                    </div>
                  ))}
                </Panel>
              </div>
            );
          })}

          <Panel className="space-y-3">
            <p className="text-ink-dim text-xs tracking-wide uppercase">
              {t.limitUse}
            </p>
            {hasLimit === false ? (
              <p className="text-ink-faint text-sm">{t.limitElsewhere}</p>
            ) : status === null ? (
              <p className="text-ink-faint text-sm">…</p>
            ) : (
              <>
                {limitOver(limit) && (
                  <>
                    <p className="text-alert text-xs">
                      {limit === "ended" ? t.limitEnded : t.limitStopped}
                    </p>
                    <a
                      href={SIGN_HREF}
                      className="text-phosphor block text-sm hover:underline"
                    >
                      {t.signNew}
                    </a>
                  </>
                )}
                <Use
                  label={t.notional}
                  used={num(status.in_use_usd)}
                  cap={num(status.mandate.max_notional_usd)}
                  dp={2}
                />
                <Use
                  label={t.trades}
                  used={num(status.trades_today)}
                  cap={num(status.mandate.max_trades_per_day)}
                  dp={0}
                />
                <Use
                  label={t.loss}
                  used={num(status.lost_today_usd)}
                  cap={num(status.max_daily_loss_usd)}
                  dp={2}
                />
              </>
            )}
            <a
              href="/cota/hourly"
              className="text-phosphor block text-sm hover:underline"
            >
              {t.board}
            </a>
          </Panel>

          <Panel className="space-y-1">
            <p className="text-ink-dim text-xs tracking-wide uppercase">
              {t.account}
            </p>
            <div className="text-ink-dim flex justify-between text-xs">
              <span>{t.value}</span>
              <span className="font-mono">{risk.valueUsd.toFixed(2)} USDC</span>
            </div>
            <div className="text-ink-dim flex justify-between text-xs">
              <span>{t.free}</span>
              <span className="font-mono">{risk.freeUsd.toFixed(2)} USDC</span>
            </div>
          </Panel>
        </>
      )}
    </main>
  );
}

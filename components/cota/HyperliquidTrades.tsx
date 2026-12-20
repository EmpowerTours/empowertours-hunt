"use client";

import { useEffect, useState } from "react";
import { Note, Panel, Pill, Stat } from "@/components/ui/primitives";
import type { HlFill, HlFillsSummary } from "@/lib/cota/hyperliquid-fills";

// ---------------------------------------------------------------------------
// Every trade this hunter made on Hyperliquid, from the public fills feed.
//
// Sits at the top of /cota/history because Hyperliquid is where Cota trades
// now. Each row is one fill as the exchange recorded it: what it did (opened
// or closed, long or short), size, price, the fee, and the PnL it closed.
// Net is closed PnL minus the fee, the same "after fees" rule as the rest of
// the results screen.
// ---------------------------------------------------------------------------

type Lang = "es" | "en";

const T = {
  es: {
    title: "Operaciones en Hyperliquid",
    lede: "Todas tus operaciones en Hyperliquid, con comisiones y resultado realizado.",
    net: "PnL neto",
    netSub: "realizado, menos comisiones",
    realised: "PnL realizado",
    realisedSub: "de lo que se cerró, antes de comisiones",
    fees: "Comisiones",
    feesSub: "pagadas en total",
    fills: "Ejecuciones",
    fillsSub: "cada compra o venta registrada",
    size: "Tamaño",
    price: "Precio",
    value: "Valor",
    fee: "Comisión",
    closedPnl: "PnL cerrado",
    rowNet: "Neto",
    explorer: "Ver en el explorador ↗",
    account: "Ver la cuenta en Hyperliquid ↗",
    empty: "Todavía no hay operaciones en Hyperliquid.",
    emptyNote:
      "Cuando abras o cierres una operación en el tablero por hora, aparecerá aquí.",
    play: "Ir al tablero por hora →",
    error: "No se pudo leer tu historial de Hyperliquid ahora.",
    errorNote: "Hyperliquid no respondió. Vuelve a intentar en un momento.",
    retry: "Reintentar",
    capped:
      "Hyperliquid solo entrega las 2,000 ejecuciones más recientes; las anteriores no entran en estos totales.",
    loading: "Cargando…",
    dirs: {
      "Open Long": "Abrir largo",
      "Close Long": "Cerrar largo",
      "Open Short": "Abrir corto",
      "Close Short": "Cerrar corto",
      "Long > Short": "Largo → corto",
      "Short > Long": "Corto → largo",
      Buy: "Compra",
      Sell: "Venta",
      Settlement: "Liquidación del mercado",
      "Liquidated Cross Long": "Liquidado (largo)",
      "Liquidated Cross Short": "Liquidado (corto)",
      "Liquidated Isolated Long": "Liquidado (largo)",
      "Liquidated Isolated Short": "Liquidado (corto)",
    } as Record<string, string>,
  },
  en: {
    title: "Hyperliquid trades",
    lede: "All your Hyperliquid trades, with fees and realised PnL.",
    net: "Net PnL",
    netSub: "realised, fees taken out",
    realised: "Realised PnL",
    realisedSub: "on what closed, before fees",
    fees: "Fees",
    feesSub: "paid in total",
    fills: "Fills",
    fillsSub: "each buy or sell recorded",
    size: "Size",
    price: "Price",
    value: "Value",
    fee: "Fee",
    closedPnl: "Closed PnL",
    rowNet: "Net",
    explorer: "See on explorer ↗",
    account: "See the account on Hyperliquid ↗",
    empty: "No Hyperliquid trades yet.",
    emptyNote:
      "When you open or close a trade on the hourly board, it shows up here.",
    play: "Go to the hourly board →",
    error: "Could not read your Hyperliquid history right now.",
    errorNote: "Hyperliquid did not answer. Try again in a moment.",
    retry: "Try again",
    capped:
      "Hyperliquid only returns the 2,000 most recent fills; older ones are not in these totals.",
    loading: "Loading…",
    dirs: {} as Record<string, string>,
  },
} as const;

interface Payload {
  wallet: string;
  accountUrl: string;
  fills: HlFill[];
  summary: HlFillsSummary;
  capped: boolean;
}

type State =
  { kind: "loading" } | { kind: "error" } | { kind: "ok"; data: Payload };

/** Signed money. Small amounts keep more decimals so a fee never reads $0.00. */
function signed(v: number): string {
  const a = Math.abs(v);
  const dp = a > 0 && a < 0.01 ? 4 : 2;
  if (a < 0.5 * 10 ** -dp) return "$0.00";
  return (v < 0 ? "−" : "+") + "$" + a.toFixed(dp);
}

function feeText(v: number, token: string, inUsd: boolean): string {
  const a = Math.abs(v);
  const dp = a > 0 && a < 0.01 ? 4 : 2;
  return inUsd ? "$" + a.toFixed(dp) : a.toFixed(Math.max(dp, 4)) + " " + token;
}

function px(v: number): string {
  return (
    "$" +
    v.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: v < 1 ? 6 : 2,
    })
  );
}

function size(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function when(ms: number, lang: Lang): string {
  return new Date(ms).toLocaleString(lang === "es" ? "es-MX" : "en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function tone(dir: string): string {
  if (/short/i.test(dir) && !/long >/i.test(dir)) return "text-band-hot";
  if (/long/i.test(dir)) return "text-phosphor";
  return "";
}

function FillRow({ f, lang }: { f: HlFill; lang: Lang }) {
  const t = T[lang];
  const closing = Math.abs(f.closedPnlUsd) > 0;
  return (
    <li
      className="border-hull-line bg-hull-2/40 rounded-xl border p-3"
      data-testid="hl-fill"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-semibold break-all">
            {f.coin}
          </span>
          <Pill className={tone(f.dir)}>{t.dirs[f.dir] ?? f.dir}</Pill>
        </div>
        <div
          className={
            "shrink-0 font-mono text-base leading-none " +
            (!closing
              ? "text-ink-dim"
              : f.netUsd >= 0
                ? "text-phosphor"
                : "text-alert")
          }
        >
          {closing
            ? signed(f.netUsd)
            : signed(-Math.abs(f.feeInUsd ? f.feeUsd : 0))}
        </div>
      </div>

      <dl className="text-ink-dim mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs max-[359px]:grid-cols-1">
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.size}</dt>
          <dd className="text-ink whitespace-nowrap">{size(f.sz)}</dd>
        </div>
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.price}</dt>
          <dd className="text-ink whitespace-nowrap">{px(f.px)}</dd>
        </div>
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.value}</dt>
          <dd className="text-ink whitespace-nowrap">
            {"$" + f.notionalUsd.toFixed(2)}
          </dd>
        </div>
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.fee}</dt>
          <dd className="text-ink whitespace-nowrap">
            {feeText(f.feeUsd, f.feeToken, f.feeInUsd)}
          </dd>
        </div>
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.closedPnl}</dt>
          <dd className="text-ink whitespace-nowrap">
            {closing ? signed(f.closedPnlUsd) : "—"}
          </dd>
        </div>
        <div className="flex min-w-0 justify-between gap-1">
          <dt>{t.rowNet}</dt>
          <dd className="text-ink whitespace-nowrap">{signed(f.netUsd)}</dd>
        </div>
      </dl>

      <div className="text-ink-faint mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[11px]">
        <time dateTime={new Date(f.timeMs).toISOString()}>
          {when(f.timeMs, lang)}
        </time>
        {f.txUrl ? (
          <a
            href={f.txUrl}
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            {t.explorer}
          </a>
        ) : null}
      </div>
    </li>
  );
}

export function HyperliquidTrades({ lang }: { lang: Lang }) {
  const t = T[lang];
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const ac = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/cota/hyperliquid/fills", {
          signal: ac.signal,
          cache: "no-store",
        });
        if (!live) return;
        if (!res.ok) {
          setState({ kind: "error" });
          return;
        }
        setState({ kind: "ok", data: (await res.json()) as Payload });
      } catch {
        if (live && !ac.signal.aborted) setState({ kind: "error" });
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [attempt]);

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="hl-trades-title"
      data-testid="hl-trades"
    >
      <div>
        <h2 id="hl-trades-title" className="text-lg font-semibold">
          {t.title}
        </h2>
        <p className="text-ink-dim mt-0.5 text-xs">{t.lede}</p>
      </div>

      {state.kind === "loading" ? (
        <Panel>
          <p className="text-ink-dim text-sm">{t.loading}</p>
        </Panel>
      ) : state.kind === "error" ? (
        <Panel className="space-y-2">
          <p className="text-sm">{t.error}</p>
          <p className="text-ink-dim text-sm leading-snug">{t.errorNote}</p>
          <button
            type="button"
            className="border-hull-line min-h-9 rounded-lg border px-3 text-xs"
            onClick={() => {
              setState({ kind: "loading" });
              setAttempt((a) => a + 1);
            }}
          >
            {t.retry}
          </button>
        </Panel>
      ) : state.data.fills.length === 0 ? (
        <Panel className="space-y-2">
          <p className="text-sm">{t.empty}</p>
          <p className="text-ink-dim text-sm leading-snug">{t.emptyNote}</p>
          <a
            href="/cota/hourly"
            className="text-ink-dim block text-sm hover:underline"
          >
            {t.play}
          </a>
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Stat
              label={t.net}
              value={signed(state.data.summary.netUsd)}
              sub={t.netSub}
              tone={state.data.summary.netUsd < 0 ? "warn" : "credit"}
            />
            <Stat
              label={t.realised}
              value={signed(state.data.summary.realisedUsd)}
              sub={t.realisedSub}
            />
            <Stat
              label={t.fees}
              value={"$" + state.data.summary.feesUsd.toFixed(4)}
              sub={t.feesSub}
            />
            <Stat
              label={t.fills}
              value={String(state.data.summary.fillCount)}
              sub={t.fillsSub}
            />
          </div>

          <ul className="flex flex-col gap-2">
            {state.data.fills.map((f) => (
              <FillRow key={f.id} f={f} lang={lang} />
            ))}
          </ul>

          {state.data.capped ? <Note>{t.capped}</Note> : null}

          <a
            href={state.data.accountUrl}
            target="_blank"
            rel="noreferrer"
            className="text-ink-dim w-fit text-sm hover:underline"
          >
            {t.account}
          </a>
        </>
      )}
    </section>
  );
}

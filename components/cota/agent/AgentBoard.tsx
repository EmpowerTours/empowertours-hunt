"use client";

// The Cota agent: software that buys BTC on the hour and holds each trade to
// a profit target, inside the limit the player already signed. Built to the
// approved mock (artifact MzTVJ1WdrNEiQwtWpUpWnT, boards 8 to 11): sign the
// rule, what it is doing, its record, turn it off.
//
// This file is the screens. The arithmetic is in lib/cota/hourly/agent.ts,
// the calls and signatures in lib/cota/hourly/client.ts, and the rule itself
// runs in Mandate, which checks every buy against the signed limit.

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import { explainPasskeyError } from "@/lib/auth/passkey";
import {
  ApiError,
  getAccess,
  getAgent,
  getMine,
  getNewerLimit,
  getMarket,
  getReplay,
  getStatus,
  load,
  sellNow,
  startAgent,
  stopAgent,
  takeOver,
  type Access,
  type LeftoverOrder,
  type Status,
} from "@/lib/cota/hourly/client";
import {
  breakEvenPrice,
  CLOSE_SLIPPAGE,
  ifSoldNow,
  ladder,
  sellsAt,
  summarise,
  type AgentStatus,
  type AgentTrade,
} from "@/lib/cota/hourly/agent";
import {
  agentPhase,
  END_MARGIN_S,
  limitEnd,
  limitState,
  momentLabel,
  SIGN_FOR_AGENT_HREF,
} from "@/lib/cota/hourly/limit";
import { RULE } from "@/lib/cota/hourly/mandate";
import css from "./Agent.module.css";
import { TEXT, type Lang, type Words } from "./text";
import { VikyLinkCard } from "./VikyLinkCard";

const DEFAULT_BPS = 30;
const LADDER_PX = 150;

const price = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const usd = (n: number) => `$${n.toFixed(2)}`;
const usd0 = (n: number) => `$${n.toFixed(0)}`;
const signed = (n: number) =>
  Math.abs(n) < 0.005
    ? "$0.00"
    : `${n < 0 ? "−" : "+"}$${Math.abs(n).toFixed(2)}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
// The daily buy limit resets at midnight UTC; show the next reset in local time.
const resetTime = (now: number, lang: Lang) => {
  const next = new Date((Math.floor(now / 86_400_000) + 1) * 86_400_000);
  return next.toLocaleTimeString(lang === "es" ? "es-MX" : "en-US", {
    hour: "numeric",
    ...(next.getMinutes() !== 0 ? { minute: "2-digit" } : {}),
    hour12: true,
  });
};
const span = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m >= 48 * 60) return `${Math.floor(m / 1440)} d`;
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
const day = (s: number, lang: Lang) =>
  new Date(s * 1000).toLocaleDateString(lang === "es" ? "es-MX" : "en-GB", {
    day: "numeric",
    month: "short",
  });
const tone = (n: number) => (n < -0.005 ? css.bad : n > 0.005 ? css.good : "");

function explain(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return explainPasskeyError(err);
}

interface Polled<T> {
  value: T | null;
  /** True when nothing has been read yet and the last try failed. */
  failed: boolean;
}

/**
 * Poll `read` every `everyMs` while `on`, keeping the last good answer. An
 * answer belongs to the reader that asked for it: a new `read` starts from
 * nothing, and an answer that arrives after a newer one is dropped.
 */
function usePolled<T>(
  read: () => Promise<T>,
  everyMs: number,
  on: boolean,
  bump = 0,
): Polled<T> {
  const [state, setState] = useState<{
    read: (() => Promise<T>) | null;
    value: T | null;
    failed: boolean;
  }>({ read: null, value: null, failed: false });
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let asked = 0;
    let shown = 0;
    const tick = () => {
      const mine = ++asked;
      read()
        .then((value) => {
          if (!alive || mine < shown) return;
          shown = mine;
          setState({ read, value, failed: false });
        })
        .catch(() => {
          if (!alive || mine < shown) return;
          setState((s) =>
            s.read === read && s.value !== null
              ? s
              : { read, value: null, failed: true },
          );
        });
    };
    tick();
    const id = window.setInterval(tick, everyMs);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [read, everyMs, on, bump]);
  return on && state.read === read
    ? { value: state.value, failed: state.failed }
    : { value: null, failed: false };
}

function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(id);
  }, [everyMs]);
  return now;
}

function Frame({
  back,
  children,
}: {
  back: React.ReactNode;
  children: React.ReactNode;
}) {
  const lang: Lang = useLocale() === "es" ? "es" : "en";
  return (
    <div className={css.app}>
      <main className={css.screen}>
        <div className={css.top}>
          {back}
          <a href="/cota/trade" className={css.back}>
            {TEXT[lang].board}
          </a>
        </div>
        {children}
      </main>
    </div>
  );
}

function Head({
  t,
  title,
  sub,
  on,
}: {
  t: Words;
  title: string;
  sub: string;
  on?: boolean;
}) {
  return (
    <div className={css.head}>
      <div className={css.headText}>
        <h1 className={css.title}>{title}</h1>
        <div className={css.sub}>{sub}</div>
      </div>
      {on !== undefined && (
        <div
          className={`${css.pill} ${on ? css.pillOn : ""}`}
          data-testid="agent-state"
        >
          {on ? t.on : t.off}
        </div>
      )}
    </div>
  );
}

function Row({ k, v, cls }: { k: string; v: string; cls?: string }) {
  return (
    <div className={css.row}>
      <span>{k}</span>
      <span className={cls}>{v}</span>
    </div>
  );
}

// ------------------------------------------------------------------ 8 the rule

function Rule({
  t,
  lang,
  digest,
  status,
  armed,
  now,
  onStarted,
}: {
  t: Words;
  lang: Lang;
  digest: string;
  status: Status | null;
  armed: boolean;
  now: number;
  onStarted: () => void;
}) {
  const [bps, setBps] = useState<number>(DEFAULT_BPS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readReplay = useCallback(() => getReplay(bps), [bps]);
  const { value: replay, failed: replayFailed } = usePolled(
    readReplay,
    120_000,
    true,
  );

  const endsS = status ? status.mandate.not_after - END_MARGIN_S : null;
  const gone =
    status !== null &&
    (status.stopped ||
      !status.key_present ||
      (endsS !== null && endsS * 1000 <= now));
  const boardTrade = (status?.open_orders.length ?? 0) > 0;
  // BTC this limit did not open. Mandate buys nothing while any is held.
  const heldUsd =
    boardTrade || (status?.leftover_orders?.length ?? 0) > 0
      ? 0
      : (status?.in_use_usd ?? 0);
  // The market has to be this far above the buy for the sale to go out.
  const needed = pct(((1 + bps / 10_000) / (1 - CLOSE_SLIPPAGE) - 1) * 10_000);

  const start = () => {
    if (!endsS) return;
    setBusy(true);
    setError(null);
    startAgent({ digest, targetBps: bps, notAfterS: endsS })
      .then(onStarted)
      .catch((e: unknown) => setError(explain(e)))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <Head t={t} title={t.ruleTitle} sub={t.ruleSub} on={false} />
      {!armed && <div className={css.banner}>{t.watchOnly}</div>}
      <div className={`${css.card} ${css.cardHot}`}>
        <div className={css.label}>{t.theRule}</div>
        <div className={css.sentence} data-testid="agent-rule">
          {t.s1a}
          <span className={css.fixed}>{usd0(RULE.notionalUsd)}</span>
          {t.s1b}
          <span className={css.fixed}>BTC</span>.
          <br />
          {t.s2a}
          <span className={css.pick}>{pct(bps)}</span>.
          <br />
          {t.s3a}
          <span className={css.fixed}>{t.keepHolding}</span>.
        </div>
      </div>
      <div>
        <div className={css.label} style={{ marginBottom: 6 }}>
          {t.sellWhenUp}
        </div>
        <div className={css.seg} role="radiogroup" aria-label={t.sellWhenUp}>
          {RULE.targetChoicesBps.map((b) => (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={b === bps}
              className={`${css.segBtn} ${b === bps ? css.segOn : ""}`}
              onClick={() => setBps(b)}
            >
              {pct(b)}
            </button>
          ))}
        </div>
      </div>
      <div className={css.card}>
        <Row k={t.oneAtATime} v={t.inUse(usd0(RULE.notionalUsd))} />
        <Row k={t.tradesADay} v={t.upTo(RULE.maxTradesPerDay)} />
        <Row k={t.stopsOn} v={endsS ? day(endsS, lang) : "…"} />
      </div>
      <div className={css.card} data-testid="agent-replay">
        {replay ? (
          <>
            <div className={css.cardTitle}>{t.replayTitle(replay.hours)}</div>
            <Row
              k={t.soldTimes(replay.sales)}
              v={signed(replay.keptUsd)}
              cls={tone(replay.keptUsd)}
            />
            {replay.open && (
              <>
                <Row
                  k={t.boughtAgainAt(price(replay.open.entry))}
                  v={t.stillOpen}
                />
                <Row
                  k={t.ifThatSoldNow}
                  v={signed(replay.open.ifSoldNowUsd)}
                  cls={tone(replay.open.ifSoldNowUsd)}
                />
              </>
            )}
            <div className={css.note}>{t.replayNote}</div>
          </>
        ) : (
          <div className={css.note}>
            {replayFailed ? t.replayFailed : t.replayWait}
          </div>
        )}
      </div>
      <div className={css.note}>{t.sellsAbove(needed)}</div>
      {!gone && boardTrade && <div className={css.banner}>{t.tradeOpen}</div>}
      {!gone && heldUsd > 0 && (
        <div className={css.banner} data-testid="agent-held-elsewhere">
          {t.heldElsewhere(usd(heldUsd))}
        </div>
      )}
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      <div className={css.grow} />
      <button
        type="button"
        className={css.cta}
        disabled={busy || gone || !endsS || !replay}
        onClick={start}
        data-testid="agent-start"
      >
        {busy ? t.signing : t.signStart}
      </button>
      <div className={`${css.note} ${css.center}`}>{t.onePasskey}</div>
    </>
  );
}

// ------------------------------------------------------------------ the limit is over

/**
 * The limit ended, was stopped, or is in its last minutes. Says which, and is
 * the way to a new one: signed on the board, then back here. Signing is always
 * the player's own act, so this only ever links to it.
 */
function Ended({
  t,
  lang,
  over,
  inactive,
  endsS,
  canSign,
}: {
  t: Words;
  lang: Lang;
  /** False in the last minutes, while the old limit still holds the key. */
  over: boolean;
  inactive: boolean;
  endsS: number | null;
  canSign: boolean;
}) {
  const when = endsS === null ? "…" : momentLabel(endsS, lang);
  return (
    <>
      <Head
        t={t}
        title={
          inactive ? t.inactiveTitle : over ? t.endedTitle : t.closingTitle
        }
        sub={
          inactive ? t.inactiveSub : over ? t.endedSub(when) : t.closingSub(when)
        }
        on={false}
      />
      <div
        className={`${css.card} ${css.cardHot}`}
        data-testid="agent-limit-over"
      >
        <div className={css.cardTitle}>{t.againTitle}</div>
        <div>1. {t.again1}</div>
        <div>2. {t.again2}</div>
        <div className={css.note}>{t.againNote}</div>
      </div>
      <div className={css.grow} />
      {!canSign ? (
        <div className={css.banner}>{t.closed}</div>
      ) : over ? (
        <a
          href={SIGN_FOR_AGENT_HREF}
          className={css.cta}
          data-testid="agent-sign-new"
        >
          {t.signNew}
        </a>
      ) : (
        <button type="button" className={css.cta} disabled>
          {t.signNewAfter(endsS === null ? "…" : clock(endsS * 1000))}
        </button>
      )}
    </>
  );
}

// ------------------------------------------------------------------ 9 what it is doing

function Ladder({
  t,
  trade,
  btc,
}: {
  t: Words;
  trade: AgentTrade;
  btc: number;
}) {
  const sale = sellsAt(trade.target_price ?? breakEvenPrice(trade.price));
  const rows = ladder(
    [
      { key: "sell", price: sale },
      { key: "even", price: breakEvenPrice(trade.price) },
      { key: "bought", price: trade.price },
      { key: "now", price: btc },
    ] as const,
    LADDER_PX,
  );
  const label = {
    sell: t.sellsItselfAt,
    even: t.breakEven,
    bought: t.boughtAt,
    now: t.btcNow,
  };
  const y = (key: string) => rows.find((r) => r.key === key)?.y ?? 0;
  const bottom = rows[rows.length - 1]?.y ?? LADDER_PX;
  return (
    <div
      className={css.ladder}
      style={{ height: bottom }}
      data-testid="agent-ladder"
    >
      <div className={css.rail} />
      <div
        className={css.railGain}
        style={{ top: y("sell"), height: Math.max(0, y("even") - y("sell")) }}
      />
      {rows.map((r) => (
        <div key={r.key}>
          <div
            className={`${css.dot} ${r.key === "now" ? css.dotNow : ""} ${r.key === "sell" ? css.dotSell : ""}`}
            style={{ top: r.y }}
          />
          <div
            className={`${css.mark} ${r.key === "now" ? css.markNow : ""} ${r.key === "sell" ? css.markSell : ""}`}
            style={{ top: r.y }}
          >
            <span>{label[r.key]}</span>
            <span>{price(r.price)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

interface Line {
  at: number;
  text: string;
  cls?: string;
}

function lines(t: Words, agent: AgentStatus, belowSale: boolean): Line[] {
  const out: Line[] = [];
  for (const e of agent.events) {
    if (e.what === "bought" && e.price && e.size)
      out.push({
        at: e.at,
        text: t.evBought(usd0(e.price * e.size), price(e.price)),
      });
    else if (e.what === "refused")
      out.push({ at: e.at, text: t.evRefused, cls: css.bad });
    else if (e.what === "would_buy")
      out.push({ at: e.at, text: t.evWould, cls: css.quiet });
  }
  for (const tr of agent.trades)
    if (tr.sold)
      out.push({
        at: tr.sold.at,
        text:
          tr.sold.net_usd === null
            ? t.evSoldPlain(price(tr.sold.price))
            : t.evSold(price(tr.sold.price), signed(tr.sold.net_usd)),
        cls: css.good,
      });
  out.sort((a, b) => b.at - a.at);
  if (belowSale) out.unshift({ at: agent.now, text: t.evHeld, cls: css.quiet });
  return out.slice(0, 5);
}

function Now({
  t,
  lang,
  agent,
  btc,
  endingS,
  now,
  onRecord,
  onOff,
}: {
  t: Words;
  lang: Lang;
  agent: AgentStatus;
  btc: number | null;
  /** When the limit ends, once that is less than a day away. */
  endingS: number | null;
  now: number;
  onRecord: () => void;
  onOff: () => void;
}) {
  const rule = agent.rule;
  const open = summarise(agent.trades).open;
  const dayStart = Math.floor(now / 86_400_000) * 86_400;
  const today = agent.trades.filter((x) => x.at >= dayStart).length;
  const max = rule?.max_trades_per_day ?? RULE.maxTradesPerDay;
  const sale = open
    ? sellsAt(open.target_price ?? breakEvenPrice(open.price))
    : null;
  const short = sale !== null && btc !== null ? sale - btc : null;
  const feed = lines(t, agent, short !== null && short > 0);

  return (
    <>
      {open ? (
        <Head
          t={t}
          title={t.holding}
          sub={
            short === null
              ? "…"
              : short > 0
                ? t.needsRise(price(short))
                : t.aboveSale
          }
          on
        />
      ) : (
        <Head
          t={t}
          title={t.waiting}
          sub={
            today >= max ? t.usedUp(resetTime(now, lang)) : t.nextBuy(clock(agent.next_buy_at * 1000))
          }
          on
        />
      )}
      {!agent.armed && <div className={css.banner}>{t.watchOnly}</div>}
      {endingS !== null && (
        <div className={css.banner} data-testid="agent-ends-soon">
          {t.endsSoon(momentLabel(endingS, lang))}
        </div>
      )}
      {open && btc !== null && (
        <div className={`${css.card} ${css.cardHot}`}>
          <Ladder t={t} trade={open} btc={btc} />
        </div>
      )}
      <div className={css.card}>
        {open ? (
          <>
            <Row
              k={t.ifSoldNow}
              v={btc === null ? "…" : signed(ifSoldNow(open, btc))}
              cls={btc === null ? "" : tone(ifSoldNow(open, btc))}
            />
            <Row k={t.openFor} v={span(now - open.at * 1000)} />
          </>
        ) : (
          <>
            <Row k={t.btcNow} v={btc === null ? "…" : price(btc)} />
            <Row k={t.nextBuyRow} v={clock(agent.next_buy_at * 1000)} />
          </>
        )}
        <Row
          k={t.tradesToday(resetTime(now, lang))}
          v={`${today} ${t.of} ${max}`}
        />
      </div>
      <div className={css.card} data-testid="agent-feed">
        <div className={css.cardTitle}>{t.whatItDid}</div>
        {feed.length === 0 && <div className={css.note}>{t.nothingYet}</div>}
        {feed.map((l, i) => (
          <div key={`${l.at}-${i}`} className={css.event}>
            <span>{clock(l.at * 1000)}</span>
            <span className={l.cls}>{l.text}</span>
          </div>
        ))}
        <button type="button" className={css.link} onClick={onRecord}>
          {t.seeRecord}
        </button>
      </div>
      <div className={css.grow} />
      <button
        type="button"
        className={css.ghost}
        onClick={onOff}
        data-testid="agent-off"
      >
        {t.turnOff}
      </button>
      <div className={`${css.note} ${css.center}`}>
        {t.checksEvery(agent.check_seconds)}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ 10 its record

function Record({
  t,
  lang,
  agent,
  btc,
  now,
  on,
  wallet,
  onBack,
}: {
  t: Words;
  lang: Lang;
  agent: AgentStatus;
  btc: number | null;
  now: number;
  on: boolean;
  wallet: string;
  onBack: () => void;
}) {
  const s = summarise(agent.trades);
  const openNet = s.open && btc !== null ? ifSoldNow(s.open, btc) : null;
  const stamp = (at: number) => `${day(at, lang)} ${clock(at * 1000)}`;
  return (
    <>
      <Head t={t} title={t.recordTitle} sub={t.recordSub} on={on} />
      <div className={css.pair}>
        <div className={css.stat}>
          <div className={css.label}>{t.kept}</div>
          <div
            className={`${css.statNum} ${tone(s.keptUsd)}`}
            data-testid="agent-kept"
          >
            {signed(s.keptUsd)}
          </div>
        </div>
        <div className={css.stat}>
          <div className={css.label}>{t.openIfSold}</div>
          <div className={`${css.statNum} ${tone(openNet ?? 0)}`}>
            {openNet === null ? (s.open ? "…" : "$0.00") : signed(openNet)}
          </div>
        </div>
      </div>
      <div className={css.note}>{t.bothCount}</div>
      <div className={css.card} style={{ gap: 0 }}>
        <div className={css.cardTitle} style={{ paddingBottom: 9 }}>
          {t.trades}
        </div>
        {agent.trades.length === 0 && (
          <div className={css.note}>{t.noTrades}</div>
        )}
        {[...agent.trades].reverse().map((tr) => {
          const net = tr.sold
            ? tr.sold.net_usd
            : btc === null
              ? null
              : ifSoldNow(tr, btc);
          return (
            <div key={tr.id} className={css.trade}>
              <div className={css.tradeText}>
                <span>
                  {tr.sold
                    ? t.soldAfter(span((tr.sold.at - tr.at) * 1000))
                    : t.openFor2(span(now - tr.at * 1000))}
                </span>
                <span>
                  {stamp(tr.at)} {price(tr.price)} {t.to}{" "}
                  {tr.sold
                    ? price(tr.sold.price)
                    : btc === null
                      ? "…"
                      : `${price(btc)} ${t.now}`}
                </span>
              </div>
              <span className={`${css.tradeNet} ${tone(net ?? 0)}`}>
                {net === null ? "…" : signed(net)}
              </span>
            </div>
          );
        })}
      </div>
      <div className={css.card}>
        <Row k={t.timesChecked} v={agent.looks.toLocaleString("en-US")} />
        <Row k={t.timesTraded} v={String(agent.trades.length + s.sold)} />
        <Row k={t.feesPaid} v={usd(s.feesUsd)} />
        {agent.rule && <Row k={t.runningSince} v={stamp(agent.rule.at)} />}
      </div>
      <div className={css.grow} />
      <a
        href={`https://app.hyperliquid.xyz/explorer/address/${wallet}`}
        target="_blank"
        rel="noreferrer"
        className={css.link}
      >
        {t.seeOnHl}
      </a>
      <button type="button" className={css.ghost} onClick={onBack}>
        {t.backToAgent}
      </button>
    </>
  );
}

// ------------------------------------------------------------------ 11 turn it off

type Choice = "keep" | "sell" | "mine";

function Off({
  t,
  lang,
  digest,
  agent,
  status,
  btc,
  onDone,
  onBack,
}: {
  t: Words;
  lang: Lang;
  digest: string;
  agent: AgentStatus;
  status: Status | null;
  btc: number | null;
  onDone: (notice: string | null) => void;
  onBack: () => void;
}) {
  const open = summarise(agent.trades).open;
  const [choice, setChoice] = useState<Choice>("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ends = status ? day(status.mandate.not_after, lang) : "…";
  const net = open && btc !== null ? ifSoldNow(open, btc) : null;
  const sale = open
    ? sellsAt(open.target_price ?? breakEvenPrice(open.price))
    : null;

  const confirm = () => {
    setBusy(true);
    setError(null);
    stopAgent({
      digest,
      release: open !== null && choice === "mine",
      sellOrderId: open !== null && choice === "sell" ? open.id : undefined,
    })
      .then((sold) => onDone(sold ? null : t.sellFailed))
      .catch((e: unknown) => setError(explain(e)))
      .finally(() => setBusy(false));
  };

  const options: { key: Choice; title: string; body: string; cls?: string }[] =
    open
      ? [
          {
            key: "keep",
            title: t.keepTitle,
            body: t.keepBody(sale === null ? "…" : price(sale), ends),
          },
          {
            key: "sell",
            title: t.sellTitle,
            body: t.sellBody(
              net === null ? "…" : signed(net),
              usd0(open.price * open.size),
            ),
            cls: css.bad,
          },
          { key: "mine", title: t.mineTitle, body: t.mineBody },
        ]
      : [];

  return (
    <>
      <Head
        t={t}
        title={t.offTitle}
        sub={open ? t.offSubOpen : t.offSubFlat}
        on
      />
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={choice === o.key}
          className={`${css.opt} ${choice === o.key ? css.optOn : ""}`}
          onClick={() => setChoice(o.key)}
          data-testid={`agent-off-${o.key}`}
        >
          <span className={css.radio} />
          <span className={css.optText}>
            <span className={o.cls}>{o.title}</span>
            <span>{o.body}</span>
          </span>
        </button>
      ))}
      <div className={css.card}>
        <Row k={t.stopsBuying} v={t.rightNow} />
        <Row k={t.signedLimit} v={t.staysEnds(ends)} />
        <Row
          k={t.moneyInHl}
          v={status ? t.staysYours(usd(status.account_value_usd)) : "…"}
        />
      </div>
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      <div className={css.grow} />
      <button
        type="button"
        className={css.cta}
        disabled={busy}
        onClick={confirm}
        data-testid="agent-off-confirm"
      >
        {busy
          ? t.signing
          : !open
            ? t.offFlat
            : choice === "keep"
              ? t.offKeep
              : choice === "sell"
                ? t.offSell
                : t.offMine}
      </button>
      <button type="button" className={css.ghostQuiet} onClick={onBack}>
        {t.leaveOn}
      </button>
    </>
  );
}

// ------------------------------------------------------------------ a trade left open after turning off

function Leftover({
  t,
  digest,
  trade,
  btc,
  over,
  canTake,
  wallet,
  onSold,
}: {
  t: Words;
  digest: string;
  trade: AgentTrade;
  btc: number | null;
  /** Its limit is over: Mandate refuses the sale, so no button offers one. */
  over: boolean;
  /** Whether the next limit can be signed to sell it. */
  canTake: boolean;
  wallet: string;
  onSold: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const net = btc === null ? null : ifSoldNow(trade, btc);
  const sell = () => {
    setBusy(true);
    setError(null);
    sellNow(digest, trade.id)
      .then((ok) => (ok ? onSold() : setError(t.notFilled)))
      .catch((e: unknown) => setError(explain(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className={`${css.card} ${css.cardHot}`} data-testid="agent-leftover">
      <div className={css.cardTitle}>{t.leftTitle}</div>
      <Row k={t.boughtAt} v={price(trade.price)} />
      {!over && (
        <Row
          k={t.sellsItselfAt}
          v={
            trade.released
              ? t.leftReleased
              : price(
                  sellsAt(trade.target_price ?? breakEvenPrice(trade.price)),
                )
          }
        />
      )}
      <Row
        k={t.ifSoldNow}
        v={net === null ? "…" : signed(net)}
        cls={net === null ? "" : tone(net)}
      />
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      {over ? (
        <>
          <div className={css.note}>
            {canTake ? t.leftAfterSigning : t.leftEnded}
          </div>
          <a
            href={`https://app.hyperliquid.xyz/explorer/address/${wallet}`}
            target="_blank"
            rel="noreferrer"
            className={css.link}
          >
            {t.seeOnHl}
          </a>
        </>
      ) : (
        <button
          type="button"
          className={css.ghost}
          disabled={busy || net === null}
          onClick={sell}
          data-testid="agent-leftover-sell"
        >
          {busy ? t.signing : t.leftSell(net === null ? "" : signed(net))}
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ a trade the last limit left open

/**
 * After a new limit is signed: the trade the ended one could no longer sell.
 * The player signs for this one trade, to sell it now or to let it wait for
 * the price it was already waiting for. Nothing happens to it before that.
 */
function TakeOver({
  t,
  digest,
  order,
  btc,
  onDone,
}: {
  t: Words;
  digest: string;
  order: LeftoverOrder;
  btc: number | null;
  onDone: (sold: boolean) => void;
}) {
  const [busy, setBusy] = useState<"keep" | "sell" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A short's result runs the other way: priced as a long only when it is one.
  const net =
    btc === null || !order.is_buy
      ? null
      : ifSoldNow({ price: order.price, size: order.size, open_fee_usd: 0 }, btc);
  const sale =
    order.target_price && order.is_buy ? price(sellsAt(order.target_price)) : null;
  const go = (what: "keep" | "sell") => {
    setBusy(what);
    setError(null);
    takeOver({ digest, orderId: order.id, sell: what === "sell" })
      .then(onDone)
      .catch((e: unknown) => setError(explain(e)))
      .finally(() => setBusy(null));
  };
  return (
    <div className={`${css.card} ${css.cardHot}`} data-testid="agent-take-over">
      <div className={css.cardTitle}>{t.takeTitle}</div>
      <Row k={t.boughtAt} v={price(order.price)} />
      <Row k={t.takeWaits} v={sale ?? t.takeWaitsProfit} />
      <Row
        k={t.ifSoldNow}
        v={net === null ? "…" : signed(net)}
        cls={net === null ? "" : tone(net)}
      />
      <div className={css.note}>{t.takeNote}</div>
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      <button
        type="button"
        className={css.ghost}
        disabled={busy !== null}
        onClick={() => go("keep")}
        data-testid="agent-take-keep"
      >
        {busy === "keep"
          ? t.signing
          : sale
            ? t.takeKeep(sale)
            : t.takeKeepProfit}
      </button>
      <button
        type="button"
        className={css.ghost}
        disabled={busy !== null || btc === null}
        onClick={() => go("sell")}
        data-testid="agent-take-sell"
      >
        {busy === "sell"
          ? t.signing
          : t.leftSell(net === null ? "…" : signed(net))}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ the page

export function AgentBoard({ back }: { back: React.ReactNode }) {
  const lang: Lang = useLocale() === "es" ? "es" : "en";
  const t = TEXT[lang];
  const auth = useAuthSlot();
  const now = useNow();
  const signedIn = auth.status === "signed-in";
  const wallet = signedIn ? auth.walletAddress : null;

  const [access, setAccess] = useState<Access | "error" | null>(null);
  useEffect(() => {
    if (!wallet) return;
    let alive = true;
    getAccess()
      .then((a) => alive && setAccess(a))
      .catch(() => alive && setAccess("error"));
    return () => {
      alive = false;
    };
  }, [wallet]);

  // The limit's digest is what this phone remembers from signing on the board.
  const [store, setStore] = useState<{
    wallet: string | null;
    digest?: string;
  }>({ wallet: null });
  if (wallet && store.wallet !== wallet)
    setStore({ wallet, digest: load(wallet).digest });
  const remembered = store.wallet === wallet ? store.digest : undefined;
  // Another phone, or cleared storage: ask Mandate which limit this wallet
  // has, so an agent started elsewhere can still be seen and turned off here.
  const readMine = useCallback(() => getMine(), []);
  const mine = usePolled(readMine, 60_000, Boolean(wallet) && !remembered);
  const digest = remembered ?? mine.value?.digest;
  const [notice, setNotice] = useState<string | null>(null);

  const [view, setView] = useState<"main" | "record" | "off">("main");
  const [bump, setBump] = useState(0);
  const readStatus = useCallback(() => getStatus(digest ?? ""), [digest]);
  const { value: status } = usePolled(
    readStatus,
    15_000,
    Boolean(digest),
    bump,
  );
  const readAgent = useCallback(() => getAgent(digest ?? ""), [digest]);
  const { value: agent, failed: agentFailed } = usePolled(
    readAgent,
    10_000,
    Boolean(digest),
    bump,
  );
  // The limit this phone remembers is over: a newer one may have been signed on
  // another phone. Asked once; with none, the page offers to sign a new one.
  const limitIsOver =
    agent !== null && agentPhase(agent, status) === "over" && wallet !== null;
  useEffect(() => {
    if (!limitIsOver || !digest) return;
    let alive = true;
    void getNewerLimit(digest).then((newer) => {
      if (alive && newer) setStore({ wallet, digest: newer });
    });
    return () => {
      alive = false;
    };
  }, [limitIsOver, wallet, digest]);
  const readMarket = useCallback(() => getMarket(), []);
  const { value: market } = usePolled(readMarket, 5_000, Boolean(wallet));
  const btc = market?.btc ?? null;

  if (auth.status === "loading" || (signedIn && access === null))
    return <Frame back={back}>{null}</Frame>;

  if (!signedIn || !wallet)
    return (
      <Frame back={back}>
        <Head t={t} title={t.ruleTitle} sub={t.signedOut} />
        <div className={css.grow} />
        <button
          type="button"
          className={css.cta}
          onClick={() => void auth.signIn().catch(() => {})}
        >
          {t.signIn}
        </button>
      </Frame>
    );

  const phase = agent === null ? null : agentPhase(agent, status);
  const takeOvers = (status?.leftover_orders ?? []).map((order) => (
    <TakeOver
      key={order.id}
      t={t}
      digest={digest ?? ""}
      order={order}
      btc={btc}
      onDone={(sold) => {
        setNotice(sold ? null : t.notFilled);
        setBump((b) => b + 1);
      }}
    />
  ));
  const canOpen =
    access !== "error" && access !== null && access.open && access.ready;

  // A running agent is always reachable, whatever else is closed: the way to
  // turn it off must never sit behind the gate that stops new trades.
  if (digest && agent && phase === "running") {
    if (view === "record")
      return (
        <Frame back={back}>
          <Record
            t={t}
            lang={lang}
            agent={agent}
            btc={btc}
            now={now}
            on
            wallet={wallet}
            onBack={() => setView("main")}
          />
        </Frame>
      );
    if (view === "off")
      return (
        <Frame back={back}>
          <Off
            t={t}
            lang={lang}
            digest={digest}
            agent={agent}
            status={status}
            btc={btc}
            onDone={(n) => {
              setNotice(n);
              setView("main");
              setBump((b) => b + 1);
            }}
            onBack={() => setView("main")}
          />
        </Frame>
      );
    return (
      <Frame back={back}>
        {takeOvers}
        <Now
          t={t}
          lang={lang}
          agent={agent}
          btc={btc}
          endingS={
            status && limitState(status, agent.now * 1000) === "ending"
              ? status.mandate.not_after
              : null
          }
          now={now}
          onRecord={() => setView("record")}
          onOff={() => setView("off")}
        />
        <VikyLinkCard wallet={wallet} t={t} lang={lang} />
      </Frame>
    );
  }

  const over = phase === "over";
  const left = agent ? summarise(agent.trades).open : null;
  // Nor does this one: what an ended limit left behind is said to everyone.
  if (digest && agent && (over || phase === "closing") && view !== "record")
    return (
      <Frame back={back}>
        {left && (
          <Leftover
            t={t}
            digest={digest}
            trade={left}
            btc={btc}
            over={over}
            canTake={status?.leftover_orders !== undefined}
            wallet={wallet}
            onSold={() => {
              setNotice(null);
              setBump((b) => b + 1);
            }}
          />
        )}
        <Ended
          t={t}
          lang={lang}
          over={over}
          inactive={
            over && limitState(status, agent.now * 1000) === "inactive"
          }
          endsS={limitEnd(agent, status)}
          canSign={canOpen}
        />
        {agent.rule && (
          <button
            type="button"
            className={css.link}
            onClick={() => setView("record")}
          >
            {t.seeRecord}
          </button>
        )}
        <VikyLinkCard wallet={wallet} t={t} lang={lang} />
      </Frame>
    );

  if (!canOpen && !(view === "record" && agent?.rule))
    return (
      <Frame back={back}>
        <Head t={t} title={t.ruleTitle} sub={t.closed} />
      </Frame>
    );

  if (!digest && !remembered && mine.value === null && !mine.failed)
    return <Frame back={back}>{null}</Frame>;

  if (!digest)
    return (
      <Frame back={back}>
        <Head t={t} title={t.needLimitTitle} sub={t.needLimit} />
        <div className={css.grow} />
        <a href="/cota/trade" className={css.cta}>
          {t.openBoard}
        </a>
        <VikyLinkCard wallet={wallet} t={t} lang={lang} />
      </Frame>
    );

  if (agent === null)
    return (
      <Frame back={back}>
        {agentFailed && (
          <>
            <Head t={t} title={t.ruleTitle} sub={t.ruleSub} />
            <div className={css.error} role="alert">
              {t.unreachable}
            </div>
          </>
        )}
      </Frame>
    );

  if (view === "record" && agent.rule)
    return (
      <Frame back={back}>
        <Record
          t={t}
          lang={lang}
          agent={agent}
          btc={btc}
          now={now}
          on={false}
          wallet={wallet}
          onBack={() => setView("main")}
        />
      </Frame>
    );

  return (
    <Frame back={back}>
      {notice && (
        <div className={css.error} role="alert">
          {notice}
        </div>
      )}
      {left && (
        <Leftover
          t={t}
          digest={digest}
          trade={left}
          btc={btc}
          over={false}
          canTake={false}
          wallet={wallet}
          onSold={() => {
            setNotice(null);
            setBump((b) => b + 1);
          }}
        />
      )}
      {takeOvers}
      <Rule
        t={t}
        lang={lang}
        digest={digest}
        status={status}
        armed={agent.armed}
        now={now}
        onStarted={() => {
          setView("main");
          setBump((n) => n + 1);
        }}
      />
      {agent.rule && (
        <button
          type="button"
          className={css.link}
          onClick={() => setView("record")}
        >
          {t.seeRecord}
        </button>
      )}
      <VikyLinkCard wallet={wallet} t={t} lang={lang} />
    </Frame>
  );
}

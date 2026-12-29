"use client";

// Cota Hourly Board: one pick is one real BTC trade on Hyperliquid, placed by
// Mandate inside a limit the player signed with their passkey. Built to the
// approved mock (artifact MzTVJ1WdrNEiQwtWpUpWnT): fund, sign, board, result,
// and the held-trade screen.
//
// This file is the screens and their wiring. The arithmetic is in
// lib/cota/hourly/round.ts, the calls and signatures in
// lib/cota/hourly/client.ts, and every refusal that matters is made on the
// server (app/api/cota/hourly/...), not here.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import { explainPasskeyError } from "@/lib/auth/passkey";
import {
  ApiError,
  enrol,
  getAccess,
  getBalance,
  getFundQuote,
  getMarket,
  getNewerLimit,
  getStatus,
  load,
  placeTrade,
  save,
  sellNow,
  stopTrading,
  type Access,
  type EnrolStep,
  type Pick,
  type Saved,
  type Status,
} from "@/lib/cota/hourly/client";
import { COUNTRY_BLOCKED_TEXT } from "@/lib/cota/hourly/countries";
import {
  endsIfSigned,
  limitOver,
  limitState,
  momentLabel,
  type LimitState,
} from "@/lib/cota/hourly/limit";
import { LIMIT } from "@/lib/cota/hourly/mandate";
import {
  MIN_FUND_USDC,
  ORIGINS,
  type FundQuote,
  type Origin,
} from "@/lib/cota/hourly/fund";
import {
  bandEdges,
  bandMid,
  bandOf,
  boardPoints,
  breakEven,
  CHIPS,
  defaultChips,
  holdTarget,
  lean,
  LEVERAGE,
  netIfClosesAt,
  notionalUsd,
  placed,
  ROUND_TRIP_FEE_RATE,
  roundAt,
  STAKES_USD,
} from "@/lib/cota/hourly/round";
import type { TradeResult } from "@/lib/cota/hourly/venue";
import css from "./Hourly.module.css";
import { TEXT, type Lang, type Words } from "./text";

const LOSS_CHOICES = [5, 10, 25] as const;
const COTA_FEE_RATE = 0.0002;
const MIN_TRADE_USD = 10;

const price = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const usd = (n: number) => `$${n.toFixed(2)}`;
const signed = (n: number) =>
  Math.abs(n) < 0.005
    ? "$0.00"
    : `${n < 0 ? "−" : "+"}$${Math.abs(n).toFixed(2)}`;
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const countdown = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const span = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

function explain(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return explainPasskeyError(err);
}

/** Poll `read` every `everyMs` while `on`, keeping the last good answer. */
function usePolled<T>(
  read: () => Promise<T>,
  everyMs: number,
  on: boolean,
  bump = 0,
): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const tick = () =>
      read()
        .then((v) => alive && setValue(v))
        .catch(() => {});
    tick();
    const id = window.setInterval(tick, everyMs);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [read, everyMs, on, bump]);
  return on ? value : null;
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
          {/* Always here, so past trades are one tap away even with no trade open. */}
          <a
            href="/cota/history"
            className={css.back}
            data-testid="hourly-all-trades"
          >
            {TEXT[lang].allTrades}
          </a>
        </div>
        {children}
      </main>
    </div>
  );
}

function Head({
  title,
  sub,
  tag,
}: {
  title: string;
  sub?: string;
  tag?: string;
}) {
  return (
    <div className={css.head}>
      <div>
        <h1>{title}</h1>
        {sub && <div className={css.sub}>{sub}</div>}
      </div>
      {tag && <div className={css.tag}>{tag}</div>}
    </div>
  );
}

function Row({
  k,
  v,
  tone,
}: {
  k: string;
  v: string;
  tone?: "win" | "lose" | "hot";
}) {
  return (
    <div className={css.row}>
      <span>{k}</span>
      <span className={`${css.num} ${tone ? css[tone] : ""}`}>{v}</span>
    </div>
  );
}

/**
 * BTC the account holds that this screen is not about: a trade the agent
 * bought, or one an ended limit left behind. Never left for another page to say.
 */
function StillHolds({ t, status }: { t: Words; status: Status | null }) {
  const held = status?.in_use_usd ?? 0;
  if (!(held > 0)) return null;
  return (
    <div className={css.card} role="status" data-testid="still-holds">
      <div className={css.small}>{t.stillHolds(usd(held))}</div>
      <a className={css.link} href="/cota/agent">
        {t.seeAgent}
      </a>
    </div>
  );
}

// ---------------------------------------------------------------- fund

function Fund({
  t,
  balance,
  mon,
  onDone,
}: {
  t: Words;
  balance: number | null;
  /** Whether this wallet may fund with MON (founder-only). */
  mon: boolean;
  onDone: () => void;
}) {
  const [origin, setOrigin] = useState<Origin>("base");
  const [amount, setAmount] = useState("30");
  const [quote, setQuote] = useState<FundQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      setQuote(await getFundQuote(origin, Number(amount)));
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!quote) return;
    await navigator.clipboard.writeText(quote.depositAddress).catch(() => {});
    setCopied(true);
  };
  const funded = balance !== null && balance >= MIN_TRADE_USD;
  const token = ORIGINS[origin].token;
  const origins = (Object.keys(ORIGINS) as Origin[]).filter(
    (o) => mon || !ORIGINS[o].allowlistOnly,
  );
  // USDC has a fixed range; MON is priced by the bridge, which checks it.
  const amountOk =
    token === "USDC" ? Number(amount) >= MIN_FUND_USDC : Number(amount) > 0;

  return (
    <>
      <Head title={t.fundTitle} sub={t.fundStep} tag={t.brand} />
      <p className={css.lead}>{t.fundLead}</p>

      {!quote && (
        <div className={css.card}>
          <div className={css.label}>{t.fundFrom}</div>
          <div className={css.pills}>
            {origins.map((o) => (
              <button
                key={o}
                type="button"
                className={`${css.pill} ${o === origin ? css.pillOn : ""}`}
                aria-pressed={o === origin}
                onClick={() => setOrigin(o)}
              >
                {ORIGINS[o].token} · {ORIGINS[o].label}
              </button>
            ))}
          </div>
          <label className={css.label} htmlFor="hourly-fund-amount">
            {t.fundAmount(token)}
          </label>
          <input
            id="hourly-fund-amount"
            className={css.input}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          />
          <button
            type="button"
            className={css.ghost}
            disabled={busy || !amountOk}
            onClick={ask}
          >
            {t.fundGet}
          </button>
        </div>
      )}

      {quote && (
        <>
          <div className={css.card}>
            <div className={css.small}>{t.fundAddress(quote.token)}</div>
            <div className={css.mono} data-testid="deposit-address">
              {quote.depositAddress}
            </div>
            <button type="button" className={css.ghost} onClick={copy}>
              {copied ? t.copied : t.copy}
            </button>
          </div>
          <div className={css.card}>
            <Row
              k={t.youSend}
              v={`${quote.send.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${quote.token} ${t.on} ${ORIGINS[quote.origin].label}`}
            />
            <Row k={t.bridgeFee} v={`${quote.feeUsdc.toFixed(2)} USDC`} />
            <Row
              k={t.arrivesAs}
              v={`${quote.arrivesUsdc.toFixed(2)} USDC`}
              tone="win"
            />
            <Row k={t.usualWait} v={t.waitValue} />
            <div className={css.small}>{t.refundNote}</div>
          </div>
        </>
      )}

      <div className={css.card}>
        <Row
          k={t.balance}
          v={balance === null ? "…" : `${balance.toFixed(2)} USDC`}
        />
        <div className={css.small}>{t.balanceNote}</div>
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
        disabled={!quote && !funded}
        onClick={onDone}
      >
        {quote ? t.sent : t.haveMoney}
      </button>
    </>
  );
}

// ---------------------------------------------------------------- sign

function Sign({
  t,
  lang,
  now,
  renew,
  status,
  onSigned,
  onFund,
}: {
  t: Words;
  lang: Lang;
  now: number;
  /** Why a new limit is needed, when an earlier one is over. */
  renew: string | null;
  status: Status | null;
  onSigned: (digest: string, lossUsd: number) => void;
  onFund: () => void;
}) {
  const [loss, setLoss] = useState<number>(LOSS_CHOICES[0]);
  const [days, setDays] = useState<number>(LIMIT.daysDefault);
  const [done, setDone] = useState<EnrolStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    setDone([]);
    try {
      const digest = await enrol({ lossUsd: loss, days }, (s) =>
        setDone((d) => [...d, s]),
      );
      onSigned(digest, loss);
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  const steps: { id: EnrolStep | "record"; title: string; body: string }[] = [
    { id: "limit", title: t.s1, body: t.s1Body(loss, days) },
    { id: "key", title: t.s2, body: t.s2Body },
    { id: "fee", title: t.s3, body: t.s3Body },
    { id: "record", title: t.s4, body: t.s4Body },
  ];
  const current = steps.find(
    (s) => s.id !== "record" && !done.includes(s.id as EnrolStep),
  )?.id;

  return (
    <>
      <Head
        title={renew ? t.renewTitle : t.signTitle}
        sub={renew ? t.renewStep : t.signStep}
        tag={t.brand}
      />
      {renew && (
        <div className={css.card} role="status" data-testid="limit-over">
          {renew}
        </div>
      )}
      <StillHolds t={t} status={status} />
      <p className={css.lead}>{t.signLead}</p>
      <div className={css.pills}>
        <span className={css.label}>{t.lossPick}</span>
        {LOSS_CHOICES.map((l) => (
          <button
            key={l}
            type="button"
            className={`${css.pill} ${l === loss ? css.pillOn : ""}`}
            aria-pressed={l === loss}
            disabled={busy}
            onClick={() => setLoss(l)}
          >
            ${l}
          </button>
        ))}
      </div>
      <div className={css.pills}>
        <span className={css.label}>{t.daysPick}</span>
        {LIMIT.daysChoices.map((d) => (
          <button
            key={d}
            type="button"
            className={`${css.pill} ${d === days ? css.pillOn : ""}`}
            aria-pressed={d === days}
            disabled={busy}
            onClick={() => setDays(d)}
          >
            {t.days(d)}
          </button>
        ))}
      </div>
      <div className={css.small} data-testid="limit-would-end">
        {t.wouldEnd(momentLabel(endsIfSigned(now, days), lang))}
      </div>
      {steps.map((s, i) => {
        const isDone = s.id !== "record" && done.includes(s.id as EnrolStep);
        const isNow = busy && s.id === current;
        return (
          <div
            key={s.id}
            className={`${css.step} ${isDone ? css.stepDone : ""} ${isNow ? css.stepNow : ""}`}
          >
            <div className={css.stepN}>{i + 1}</div>
            <div className={css.stepBody}>
              <div className={css.cardTitle}>{s.title}</div>
              <div className={css.small}>{s.body}</div>
            </div>
            <div className={css.stepState}>
              {s.id === "record"
                ? t.soon
                : isDone
                  ? t.signed
                  : isNow
                    ? t.signing
                    : t.next}
            </div>
          </div>
        );
      })}
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      <div className={css.grow} />
      <button type="button" className={css.cta} disabled={busy} onClick={go}>
        {busy ? t.signing : t.signCta}
      </button>
      <button
        type="button"
        className={css.ghost}
        disabled={busy}
        onClick={onFund}
      >
        {t.addMoney}
      </button>
      <div className={`${css.small} ${css.center}`}>{t.stopNote}</div>
    </>
  );
}

// ---------------------------------------------------------------- board

function Board({
  t,
  lang,
  digest,
  lossUsd,
  btc,
  status,
  limit,
  now,
  onPlaced,
  onFund,
}: {
  t: Words;
  lang: Lang;
  digest: string;
  lossUsd: number;
  btc: number | null;
  status: Status | null;
  limit: LimitState | null;
  now: number;
  onPlaced: (pick: Pick) => void;
  onFund: () => void;
}) {
  const round = roundAt(now);
  // The bands are fixed for the round the first time a price is seen, so they
  // do not slide under the player's chips while they choose.
  const [frame, setFrame] = useState<{
    closesAt: number;
    edges: number[];
  } | null>(null);
  if (btc !== null && frame?.closesAt !== round.closesAt)
    setFrame({ closesAt: round.closesAt, edges: bandEdges(btc) });

  const [chips, setChips] = useState<number[]>(defaultChips);
  const [stake, setStake] = useState<number>(STAKES_USD[0]);
  const [hold, setHold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Said only once Mandate has: an unread limit is not an active one.
  const tag = limit === null ? undefined : t.limitActive;
  if (btc === null || !frame) {
    return <Head title={t.boardTitle} sub={t.boardSub} tag={tag} />;
  }
  const { edges } = frame;
  const inHand = CHIPS - placed(chips);
  const side = lean(edges, chips, btc);
  const top = Math.max(...chips, 1);
  const closeLabel = clock(round.closesAt);

  const tap = (k: number) => {
    setChips((c) => {
      const next = [...c];
      const hand = CHIPS - placed(c);
      if (hand >= 5) {
        next[k] += 5;
        return next;
      }
      // Nothing in hand: take from the band farthest from the one tapped.
      const from = next
        .map((n, i) => ({ n, i }))
        .filter((x) => x.i !== k && x.n > 0)
        .sort((a, b) => Math.abs(b.i - k) - Math.abs(a.i - k))[0];
      if (!from) return c;
      const move = Math.min(5, from.n);
      next[from.i] -= move;
      next[k] += move;
      return next;
    });
  };

  const labels = [
    `${t.below} ${price(edges[0])}`,
    ...edges.slice(0, -1).map((e) => price(e)),
    `${t.above} ${price(edges[edges.length - 1])}`,
  ];
  const nowBand = bandOf(edges, btc);
  const best = chips.indexOf(Math.max(...chips));
  const scenarioWin = bandMid(edges, best);
  const scenarioLose = bandMid(edges, edges.length - best);
  const balance = status?.account_value_usd ?? null;
  const tooLow = balance !== null && balance < stake;

  const go = async () => {
    if (!side) return;
    setBusy(true);
    setError(null);
    try {
      const done = await placeTrade({
        digest,
        side,
        notionalUsd: notionalUsd(stake),
        leverage: LEVERAGE,
        closeAtS: Math.floor(round.closesAt / 1000),
        hold,
        targetPrice: hold ? holdTarget(side, edges, chips, btc) : null,
      });
      onPlaced({
        orderId: done.id,
        side,
        stakeUsd: stake,
        entry: done.price,
        size: done.size,
        chips,
        edges,
        closesAt: round.closesAt,
        hold,
        placedAt: now,
        targetPrice:
          (hold ? holdTarget(side, edges, chips, done.price) : null) ??
          undefined,
      });
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title={t.boardTitle} sub={t.boardSub} tag={tag} />
      {status && limit === "ending" && (
        <div className={css.card} role="status" data-testid="limit-ends-soon">
          <div className={css.small}>
            {t.endsSoon(momentLabel(status.mandate.not_after, lang))}
          </div>
        </div>
      )}
      <StillHolds t={t} status={status} />
      <div className={css.priceRow}>
        <div>
          {t.btcNow} <b>{price(btc)}</b>
        </div>
        <div className={css.hot}>
          {t.locksIn} {countdown(round.locksAt - now)} · {t.closes} {closeLabel}
        </div>
      </div>
      <div className={css.board}>
        {labels
          .map((label, k) => ({ label, k }))
          .reverse()
          .map(({ label, k }) => (
            <button
              key={k}
              type="button"
              className={`${css.band} ${chips[k] > 0 ? css.bandOn : ""} ${k === nowBand ? css.bandNow : ""}`}
              onClick={() => tap(k)}
              aria-label={`${label}: ${chips[k]}`}
            >
              <span className={css.bandLabel}>{label}</span>
              <span className={css.bandBar}>
                {chips[k] > 0 && (
                  <i style={{ width: `${(chips[k] / top) * 100}%` }} />
                )}
              </span>
              <span className={css.bandChips}>{chips[k]}</span>
            </button>
          ))}
      </div>
      <div className={css.note}>
        {inHand > 0 ? t.inHand(inHand) : t.tapHint}
      </div>
      <div className={css.pills}>
        {STAKES_USD.map((s) => (
          <button
            key={s}
            type="button"
            className={`${css.pill} ${s === stake ? css.pillOn : ""}`}
            aria-pressed={s === stake}
            onClick={() => setStake(s)}
          >
            {s === stake ? `${t.stake} $${s}` : `$${s}`}
          </button>
        ))}
        <button
          type="button"
          className={css.pill}
          onClick={() => setChips(chips.map(() => 0))}
        >
          {t.clear}
        </button>
      </div>

      <div className={css.card}>
        {side ? (
          <>
            <div className={css.cardTitle}>
              {side === "long" ? t.leanUp : t.leanDown}{" "}
              <span className={side === "long" ? css.win : css.lose}>
                {side === "long" ? t.long : t.short}
              </span>
            </div>
            <Row
              k={t.trade}
              v={`$${stake} ${t.at} ${LEVERAGE}x = $${notionalUsd(stake)} ${t.ofBtc}`}
            />
            {[scenarioWin, scenarioLose].map((p) => {
              const net = netIfClosesAt(side, stake, btc, p);
              return (
                <Row
                  key={p}
                  k={`${t.ifCloses} ${price(p)}`}
                  v={signed(net)}
                  tone={net >= 0 ? "win" : "lose"}
                />
              );
            })}
          </>
        ) : (
          <div className={css.small}>{t.noLean}</div>
        )}
      </div>

      <div className={css.pills}>
        <span className={css.label}>{t.atClose(closeLabel)}</span>
        <button
          type="button"
          className={`${css.pill} ${css.pillGrow} ${!hold ? css.pillOn : ""}`}
          aria-pressed={!hold}
          onClick={() => setHold(false)}
        >
          {t.sellAnyway}
        </button>
        <button
          type="button"
          className={`${css.pill} ${css.pillGrow} ${hold ? css.pillOn : ""}`}
          aria-pressed={hold}
          onClick={() => setHold(true)}
        >
          {t.holdProfit}
        </button>
      </div>
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      {tooLow && (
        <button type="button" className={css.ghost} onClick={onFund}>
          {t.lowBalance} {t.addMoney}
        </button>
      )}
      <button
        type="button"
        className={css.cta}
        disabled={busy || !side || inHand > 0 || tooLow}
        onClick={go}
      >
        {busy ? t.placing : t.place}
      </button>
      <div className={css.note}>
        {t.boardNote(closeLabel, lossUsd, status?.trades_today ?? 0)}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- open trade

function OpenTrade({
  t,
  lang,
  digest,
  wallet,
  pick,
  btc,
  status,
  over,
  now,
  onChanged,
  onSignNew,
  canSign,
}: {
  t: Words;
  lang: Lang;
  digest: string;
  wallet: string;
  pick: Pick;
  btc: number | null;
  status: Status | null;
  /** Its limit is over: Mandate refuses the sale, so no button offers one. */
  over: boolean;
  now: number;
  onChanged: () => void;
  onSignNew: () => void;
  canSign: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const after = now >= pick.closesAt;
  const closeLabel = clock(pick.closesAt);
  const dir = pick.side === "long" ? 1 : -1;
  const net =
    btc === null
      ? null
      : (btc - pick.entry) * pick.size * dir -
        pick.entry * pick.size * ROUND_TRIP_FEE_RATE;
  const even = breakEven(pick.side, pick.entry);
  // What Mandate holds decides when it sells: its stored target, floored at
  // break-even on the real fill. A trade Mandate has no target for (placed
  // before targets existed) sells at break-even, as it always did.
  const stored = status?.open_orders.find((o) => o.id === pick.orderId);
  const sellsAt = !pick.hold
    ? even
    : stored
      ? stored.target_price
        ? pick.side === "long"
          ? Math.max(stored.target_price, even)
          : Math.min(stored.target_price, even)
        : even
      : (pick.targetPrice ?? even);
  const until = status ? new Date(status.mandate.not_after * 1000) : null;
  const untilLabel = until
    ? until.toLocaleDateString(lang === "es" ? "es-MX" : "en-GB", {
        day: "numeric",
        month: "short",
      })
    : "…";

  const sell = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await sellNow(digest, pick.orderId))) setError(t.notFilled);
      onChanged();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head
        title={after ? t.roundClosed(closeLabel) : t.roundCloses(closeLabel)}
        sub={btc === null ? undefined : `${t.btcNow} ${price(btc)}`}
        tag={over ? t.limitOver : status ? t.limitActive : undefined}
      />
      {over && (
        <div className={css.card} role="status" data-testid="open-trade-over">
          <div className={css.cardTitle}>{t.overOpenTitle}</div>
          <div className={css.small}>
            {status?.leftover_orders ? t.overOpenTake : t.overOpen}
          </div>
        </div>
      )}
      <div className={`${css.card} ${css.cardHot}`}>
        <div className={css.cardTitle}>
          {after ? t.tradeStillOpen : t.tradeOpen}
        </div>
        <div
          className={`${css.big} ${net !== null && net >= 0 ? css.win : css.lose}`}
        >
          {net === null ? "…" : signed(net)}
        </div>
        <div className={css.small}>
          {t.ifSoldNow}{" "}
          {over
            ? ""
            : pick.hold
              ? after
                ? t.choseHold
                : ""
              : after
                ? t.lateSell
                : t.choseSell(closeLabel)}
        </div>
      </div>
      <div className={css.card}>
        <Row
          k={pick.side === "long" ? t.openedLong : t.openedShort}
          v={`${usd(pick.entry * pick.size)} ${t.at} ${price(pick.entry)}`}
        />
        {btc !== null && (
          <Row
            k={t.btcNow}
            v={`${price(btc)} (${((btc / pick.entry - 1) * 100).toFixed(2).replace("-", "−")}%)`}
          />
        )}
        {pick.hold && !over && (
          <Row
            k={pick.side === "long" ? t.sellsAbove : t.sellsBelow}
            v={price(sellsAt)}
            tone="win"
          />
        )}
        <Row k={t.openFor} v={span(now - pick.placedAt)} />
        {pick.hold && !over && <Row k={t.canWait} v={untilLabel} />}
      </div>
      <div className={css.card}>
        {!over && <Row k={t.nextPick} v={t.waits} />}
        {status?.max_daily_loss_usd !== undefined && (
          <Row
            k={t.lostToday}
            v={`${usd(status.lost_today_usd ?? 0)} ${t.of} ${usd(status.max_daily_loss_usd)}`}
          />
        )}
      </div>
      <a
        className={css.link}
        href={`https://app.hyperliquid.xyz/explorer/address/${wallet}`}
        target="_blank"
        rel="noreferrer"
      >
        {t.seeOnHl}
      </a>
      <div className={css.grow} />
      {pick.hold && !over && (
        <div className={css.small}>{t.holdNote(untilLabel)}</div>
      )}
      {error && (
        <div className={css.error} role="alert">
          {error}
        </div>
      )}
      {over ? (
        canSign && (
          <button
            type="button"
            className={css.cta}
            onClick={onSignNew}
            data-testid="open-trade-sign-new"
          >
            {t.renewTitle}
          </button>
        )
      ) : (
        <button
          type="button"
          className={css.danger}
          disabled={busy}
          onClick={sell}
        >
          {busy ? t.selling : t.sellNow(net === null ? "…" : signed(net))}
        </button>
      )}
    </>
  );
}

// ---------------------------------------------------------------- result

function Result({
  t,
  digest,
  wallet,
  pick,
  trade,
  status,
  over,
  now,
  onNext,
  onStopped,
}: {
  t: Words;
  digest: string;
  wallet: string;
  pick: Pick;
  trade: TradeResult;
  status: Status | null;
  /** The limit is over: the next step is a new one, not the next round. */
  over: boolean;
  now: number;
  onNext: () => void;
  onStopped: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exit = trade.exit ?? pick.entry;
  const cotaFee = trade.notionalUsd * COTA_FEE_RATE;
  const points = boardPoints(pick.chips, bandOf(pick.edges, exit));
  const win = trade.netUsd >= 0;

  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await stopTrading(digest);
      onStopped();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head
        title={t.roundClosed(clock(pick.closesAt))}
        sub={`${t.closedAt} ${price(exit)}`}
        tag={over ? t.limitOver : status ? t.limitActive : undefined}
      />
      <StillHolds t={t} status={status} />
      <div className={`${css.card} ${win ? css.cardWin : ""}`}>
        <div className={css.small}>{t.yourTrade}</div>
        <div
          className={`${css.big} ${win ? css.win : css.lose}`}
          data-testid="result-net"
        >
          {signed(trade.netUsd)}
        </div>
        <div className={css.small}>{t.afterFees}</div>
      </div>
      <div className={css.card}>
        <Row
          k={pick.side === "long" ? t.openedLong : t.openedShort}
          v={`${usd(trade.notionalUsd)} ${t.at} ${price(trade.entry)}`}
        />
        <Row
          k={t.closedAt}
          v={`${price(exit)} (${((exit / trade.entry - 1) * 100).toFixed(2).replace("-", "−")}%)`}
        />
        <Row
          k={trade.grossUsd >= 0 ? t.priceGain : t.priceLoss}
          v={signed(trade.grossUsd)}
          tone={trade.grossUsd >= 0 ? "win" : "lose"}
        />
        <Row
          k={t.hlFees}
          v={`−$${Math.max(0, trade.feesUsd - cotaFee).toFixed(3)}`}
        />
        <Row k={t.cotaFee} v={`−$${cotaFee.toFixed(3)}`} />
      </div>
      <div className={css.card}>
        <Row
          k={t.score}
          v={`${points >= 0 ? "+" : "−"}${Math.abs(points)} ${t.points}`}
        />
        <Row k={t.today} v={t.tradesOf(status?.trades_today ?? 1)} />
        {status?.max_daily_loss_usd !== undefined && (
          <Row
            k={t.lostToday}
            v={`${usd(status.lost_today_usd ?? 0)} ${t.of} ${usd(status.max_daily_loss_usd)}`}
          />
        )}
      </div>
      <a
        className={css.link}
        href={`https://app.hyperliquid.xyz/explorer/address/${wallet}`}
        target="_blank"
        rel="noreferrer"
      >
        {t.seeOnHl}
      </a>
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
        onClick={onNext}
      >
        {over ? t.renewTitle : t.playNext(clock(roundAt(now).closesAt))}
      </button>
      {!over && (
        <button
          type="button"
          className={css.danger}
          disabled={busy}
          onClick={stop}
        >
          {busy ? t.stopping : t.stop}
        </button>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the whole thing

interface HourlyBoardProps {
  /** The way home, rendered by the page: the app's WebView has no back button. */
  back: React.ReactNode;
  /**
   * "fund" opens on the funding screen: /cota/deposit is that door. "sign" is
   * /cota/enroll: with the limit over, a finished trade does not stand in front
   * of the signing screen.
   */
  start?: "fund" | "sign";
  /** Where to go once a limit is signed; the board itself when absent. */
  signedHref?: string;
}

export function HourlyBoard({ back, start, signedHref }: HourlyBoardProps) {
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

  // What this phone remembers, tagged with the wallet it belongs to so a
  // wallet switch reads its own record before anything is drawn.
  const [store, setStore] = useState<{ wallet: string | null; saved: Saved }>({
    wallet: null,
    saved: {},
  });
  if (wallet && store.wallet !== wallet)
    setStore({ wallet, saved: load(wallet) });
  const saved = store.wallet === wallet ? store.saved : {};
  const update = useCallback(
    (next: Saved) => {
      if (!wallet) return;
      setStore({ wallet, saved: next });
      save(wallet, next);
    },
    [wallet],
  );

  const [funding, setFunding] = useState(start === "fund");
  const [bump, setBump] = useState(0);
  const { digest, pick } = saved;

  const readStatus = useCallback(() => getStatus(digest ?? ""), [digest]);
  const status = usePolled(readStatus, 10_000, Boolean(digest), bump);
  const readBalance = useCallback(() => getBalance(wallet ?? ""), [wallet]);
  const balance = usePolled(
    readBalance,
    10_000,
    Boolean(wallet) && (!digest || funding),
  );
  const since = pick ? pick.placedAt - 5_000 : undefined;
  const readMarket = useCallback(() => getMarket(since), [since]);
  const market = usePolled(readMarket, 5_000, Boolean(wallet), bump);

  const limit = useMemo(() => limitState(status, now), [status, now]);
  const limitGone = limitOver(limit);
  // Set when the player asks to sign past a trade its ended limit left open.
  const [renewing, setRenewing] = useState(false);

  // A newer limit may have been signed on another phone. Use that one rather
  // than ask for a signature that would replace it and end what runs under it.
  const hasPick = Boolean(pick);
  useEffect(() => {
    if (!limitGone || hasPick || !digest) return;
    let alive = true;
    void getNewerLimit(digest).then((newer) => {
      if (alive && newer) update({ digest: newer });
    });
    return () => {
      alive = false;
    };
  }, [limitGone, hasPick, digest, update]);

  if (auth.status === "loading" || (signedIn && access === null))
    return <Frame back={back}>{null}</Frame>;

  if (!signedIn || !wallet) {
    return (
      <Frame back={back}>
        <Head title={t.signedOutTitle} sub={t.boardSub} />
        <p className={css.lead}>{t.signedOutBody}</p>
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
  }

  const trade = market?.trade ?? null;
  const btc = market?.btc ?? null;
  const canOpen =
    access !== "error" && access !== null && access.open && access.ready;

  // A trade already open is always reachable, whatever else is closed: the way
  // out must never sit behind the gate that stops new trades.
  // The one thing past it is a new limit, once the trade's own is over.
  const straightToSign = start === "sign" && limitGone && canOpen;
  if (digest && pick && straightToSign && market === null)
    return <Frame back={back}>{null}</Frame>;
  const pastPick =
    limitGone &&
    canOpen &&
    (renewing || (straightToSign && trade?.closed === true));
  if (digest && pick && !pastPick) {
    if (trade?.closed) {
      return (
        <Frame back={back}>
          <Result
            t={t}
            digest={digest}
            wallet={wallet}
            pick={pick}
            trade={trade}
            status={status}
            over={limitGone}
            now={now}
            onNext={() => update({ digest, lossUsd: saved.lossUsd })}
            onStopped={() => update({})}
          />
        </Frame>
      );
    }
    return (
      <Frame back={back}>
        <OpenTrade
          t={t}
          lang={lang}
          digest={digest}
          wallet={wallet}
          pick={pick}
          btc={btc}
          status={status}
          over={limitGone}
          now={now}
          onChanged={() => setBump((b) => b + 1)}
          onSignNew={() => setRenewing(true)}
          canSign={canOpen}
        />
      </Frame>
    );
  }

  if (!canOpen) {
    const why =
      access === "error" || access === null || !access.ready
        ? t.notReady
        : access.reason === "country_blocked"
          ? COUNTRY_BLOCKED_TEXT[lang]
          : t.closedMoney;
    return (
      <Frame back={back}>
        <Head title={t.boardTitle} sub={t.boardSub} />
        <div className={css.card} role="status" data-testid="hourly-closed">
          <div className={css.small}>{why}</div>
        </div>
        <div className={css.grow} />
        <a className={css.cta} href="/cota/chips">
          {t.freeBoard}
        </a>
      </Frame>
    );
  }

  if (funding || (!digest && balance !== null && balance < MIN_TRADE_USD)) {
    return (
      <Frame back={back}>
        <Fund
          t={t}
          balance={balance}
          mon={access.monFunding === true}
          onDone={() => setFunding(false)}
        />
      </Frame>
    );
  }

  if (!digest || limitGone) {
    if (!digest && balance === null) return <Frame back={back}>{null}</Frame>;
    return (
      <Frame back={back}>
        <Sign
          t={t}
          lang={lang}
          now={now}
          status={status}
          renew={
            limit === "ended" && status
              ? t.renewEnded(momentLabel(status.mandate.not_after, lang))
              : limit === "inactive"
                ? t.renewInactive
                : null
          }
          onSigned={(d, lossUsd) => {
            update({ digest: d, lossUsd });
            setRenewing(false);
            if (signedHref) window.location.assign(signedHref);
          }}
          onFund={() => setFunding(true)}
        />
      </Frame>
    );
  }

  return (
    <Frame back={back}>
      <Board
        t={t}
        lang={lang}
        digest={digest}
        lossUsd={saved.lossUsd ?? status?.max_daily_loss_usd ?? LOSS_CHOICES[0]}
        btc={btc}
        status={status}
        limit={limit}
        now={now}
        onPlaced={(p) => {
          update({ ...saved, pick: p });
          setBump((b) => b + 1);
        }}
        onFund={() => setFunding(true)}
      />
    </Frame>
  );
}

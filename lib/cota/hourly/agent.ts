// The arithmetic behind the agent screens: where a trade it bought sells
// itself, what it would fetch now, where the marks sit on the price ladder,
// and what the rule would have done on recent prices. Pure, so the numbers on
// the screen can be tested without a venue.

import { HOUR_MS, ROUND_TRIP_FEE_RATE } from "./round";
import { TAKER_FEE_RATE } from "./risk";

/** Mandate judges a sale at the worst price it may fill at: this far under the market. */
export const CLOSE_SLIPPAGE = 0.002;
/** The buy pays the taker fee plus Cota's 2 bps. */
const OPEN_FEE_RATE = TAKER_FEE_RATE + 0.0002;

export interface AgentTrade {
  id: string;
  at: number;
  price: number;
  size: number;
  target_price: number | null;
  open_fee_usd: number;
  released: boolean;
  sold: { at: number; price: number; net_usd: number | null } | null;
}

export interface AgentEvent {
  at: number;
  what: "trying" | "bought" | "refused" | "would_buy";
  price?: number;
  size?: number;
  target_price?: number;
  error?: string;
}

export interface AgentRule {
  id: string;
  at: number;
  notional_usd: number;
  leverage: number;
  target_bps: number;
  max_trades_per_day: number;
  not_after: number;
  stopped_at: number | null;
}

export interface AgentStatus {
  armed: boolean;
  now: number;
  market: string;
  rule: AgentRule | null;
  state: "off" | "holding" | "waiting";
  trades: AgentTrade[];
  events: AgentEvent[];
  looks: number;
  next_buy_at: number;
  check_seconds: number;
}

/** The price the rule waits for after buying at `entry`. */
export const targetPrice = (entry: number, bps: number) =>
  entry * (1 + bps / 10_000);

/**
 * The market price at which the trade actually sells. A sale goes out only
 * when its worst possible fill still reaches the target, so BTC has to be
 * this much above it.
 */
export const sellsAt = (target: number) => target / (1 - CLOSE_SLIPPAGE);

/** The price past which a bought trade is in profit after fees. */
export const breakEvenPrice = (entry: number) =>
  entry * (1 + ROUND_TRIP_FEE_RATE);

/** What an open trade would net if sold at `mid` now, after both fees. */
export function ifSoldNow(
  t: Pick<AgentTrade, "price" | "size" | "open_fee_usd">,
  mid: number,
): number {
  const openFee = t.open_fee_usd || t.price * t.size * OPEN_FEE_RATE;
  return (mid - t.price) * t.size - openFee - mid * t.size * TAKER_FEE_RATE;
}

export interface Summary {
  keptUsd: number;
  feesUsd: number;
  open: AgentTrade | null;
  sold: number;
}

/** Money kept from finished trades, fees paid so far, and the trade still open. */
export function summarise(trades: AgentTrade[]): Summary {
  let keptUsd = 0;
  let feesUsd = 0;
  let sold = 0;
  let open: AgentTrade | null = null;
  for (const t of trades) {
    if (!t.sold) {
      open = t;
      feesUsd += t.open_fee_usd;
      continue;
    }
    sold += 1;
    if (t.sold.net_usd === null) {
      // The sale's result is not in yet; the buy's fee is already known.
      feesUsd += t.open_fee_usd;
      continue;
    }
    keptUsd += t.sold.net_usd;
    feesUsd += (t.sold.price - t.price) * t.size - t.sold.net_usd;
  }
  return { keptUsd, feesUsd, open, sold };
}

export interface Mark<K extends string = string> {
  key: K;
  price: number;
}

/**
 * Where each mark sits on a ladder `height` px tall: highest price at the top,
 * spaced by price, and never closer than `gap` px so the labels stay legible.
 */
export function ladder<K extends string>(
  marks: Mark<K>[],
  height: number,
  gap = 26,
): (Mark<K> & { y: number })[] {
  const sorted = [...marks].sort((a, b) => b.price - a.price);
  if (sorted.length === 0) return [];
  const hi = sorted[0].price;
  const lo = sorted[sorted.length - 1].price;
  const room = Math.max(height, gap * (sorted.length - 1));
  const out = sorted.map((m) => ({
    ...m,
    y: hi === lo ? 0 : ((hi - m.price) / (hi - lo)) * room,
  }));
  for (let i = 1; i < out.length; i++)
    out[i].y = Math.max(out[i].y, out[i - 1].y + gap);
  // Pushing marks apart can run past the bottom: pull the tail back up.
  out[out.length - 1].y = Math.min(out[out.length - 1].y, room);
  for (let i = out.length - 2; i >= 0; i--)
    out[i].y = Math.min(out[i].y, out[i + 1].y - gap);
  return out;
}

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/** Hyperliquid's candle rows as numbers, oldest first. Rows that are not candles are dropped. */
export function parseCandles(answer: unknown): Candle[] {
  if (!Array.isArray(answer)) return [];
  const out: Candle[] = [];
  for (const row of answer) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const c = {
      t: Number(r.t),
      o: Number(r.o),
      h: Number(r.h),
      l: Number(r.l),
      c: Number(r.c),
    };
    if (Object.values(c).every((n) => Number.isFinite(n) && n > 0)) out.push(c);
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface Replay {
  sales: number;
  keptUsd: number;
  open: { entry: number; ifSoldNowUsd: number } | null;
  hours: number;
}

/**
 * What the rule would have done over `candles`: buy at the open of each hour
 * when nothing is open, sell when the market reaches the sale price, never
 * sell lower. A sale is assumed to fill at that price, which is slightly kind
 * to the rule: past prices, not a forecast.
 */
export function replay(
  candles: Candle[],
  rule: { targetBps: number; notionalUsd: number; maxTradesPerDay: number },
): Replay {
  let entry = 0;
  let size = 0;
  let keptUsd = 0;
  let sales = 0;
  let day = -1;
  let buysToday = 0;
  for (const k of candles) {
    if (size === 0) {
      if (k.t % HOUR_MS !== 0) continue;
      const d = Math.floor(k.t / (24 * HOUR_MS));
      if (d !== day) {
        day = d;
        buysToday = 0;
      }
      if (buysToday >= rule.maxTradesPerDay) continue;
      size = Math.floor((rule.notionalUsd / k.o) * 1e5) / 1e5;
      if (size === 0) continue;
      entry = k.o;
      buysToday += 1;
    }
    const exit = sellsAt(targetPrice(entry, rule.targetBps));
    if (k.h >= exit) {
      keptUsd +=
        (exit - entry) * size -
        entry * size * OPEN_FEE_RATE -
        exit * size * TAKER_FEE_RATE;
      sales += 1;
      size = 0;
    }
  }
  const last = candles[candles.length - 1];
  return {
    sales,
    keptUsd,
    open:
      size > 0 && last
        ? {
            entry,
            ifSoldNowUsd: ifSoldNow(
              { price: entry, size, open_fee_usd: 0 },
              last.c,
            ),
          }
        : null,
    hours: last ? Math.round((last.t - candles[0].t) / HOUR_MS) : 0,
  };
}

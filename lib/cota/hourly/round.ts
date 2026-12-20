// The hourly board's arithmetic: when a round closes, where its price bands
// sit, which way a spread of chips leans, and what a trade would pay.
//
// Pure functions, shared by the screen and its tests. The trade itself is
// placed, limited and closed by Mandate; nothing here decides anything about
// money beyond the numbers shown before the player signs.

export const HOUR_MS = 3_600_000;
/** A pick must leave the trade at least this long to run. */
export const MIN_RUN_MS = 30 * 60_000;
export const CHIPS = 100;
/** Bands on the board: one open-ended at each end, five between. */
export const BANDS = 7;
/** Leverage every hourly trade uses. */
export const LEVERAGE = 2;
/** Open plus close on Hyperliquid, plus our 0.02% on the open. */
export const ROUND_TRIP_FEE_RATE = 0.0011;
export const STAKES_USD = [10, 25, 50] as const;

export interface Round {
  /** When picks for this round stop. */
  locksAt: number;
  /** The top of the hour the trade closes at. */
  closesAt: number;
}

/** The round open for picks now: the next top of the hour at least MIN_RUN_MS away. */
export function roundAt(nowMs: number): Round {
  let closesAt = (Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS;
  if (closesAt - nowMs <= MIN_RUN_MS) closesAt += HOUR_MS;
  return { locksAt: closesAt - MIN_RUN_MS, closesAt };
}

/** Band width: about a third of a percent of the price, on a round number. */
export function bandStep(price: number): number {
  const raw = price * 0.0033;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 1.5, 2, 2.5, 5, 10].find((m) => m * unit >= raw) ?? 10;
  return nice * unit;
}

/** The six edges between the seven bands, low to high, with `price` in the middle band. */
export function bandEdges(price: number): number[] {
  const step = bandStep(price);
  const lower = Math.floor(price / step) * step;
  return [-2, -1, 0, 1, 2, 3].map((k) => lower + k * step);
}

/** Band holding `price`: 0 is below the lowest edge, 6 is at or above the highest. */
export function bandOf(edges: number[], price: number): number {
  let k = 0;
  while (k < edges.length && price >= edges[k]) k++;
  return k;
}

/** The price a band stands for: its middle, or half a step past the edge at either end. */
export function bandMid(edges: number[], band: number): number {
  const step = edges[1] - edges[0];
  if (band <= 0) return edges[0] - step / 2;
  if (band >= edges.length) return edges[edges.length - 1] + step / 2;
  return (edges[band - 1] + edges[band]) / 2;
}

/** The mock's starting spread: most chips on the band the price is in and the one above. */
export function defaultChips(): number[] {
  return [0, 10, 15, 30, 35, 10, 0];
}

export const placed = (chips: number[]) => chips.reduce((a, c) => a + c, 0);

/** Where the chips say the price will close: the chip-weighted band middle. */
export function expectedClose(edges: number[], chips: number[]): number | null {
  const total = placed(chips);
  if (total <= 0) return null;
  return chips.reduce((a, c, k) => a + c * bandMid(edges, k), 0) / total;
}

export type Side = "long" | "short";

/** Which way the chips lean against the price now, or null when they do not lean. */
export function lean(
  edges: number[],
  chips: number[],
  price: number,
): Side | null {
  const e = expectedClose(edges, chips);
  if (e === null) return null;
  const step = edges[1] - edges[0];
  if (Math.abs(e - price) < step * 0.02) return null;
  return e > price ? "long" : "short";
}

/** Dollars of BTC a stake buys. */
export const notionalUsd = (stakeUsd: number) => stakeUsd * LEVERAGE;

/** What the trade nets after every fee if BTC closes at `close`. */
export function netIfClosesAt(
  side: Side,
  stakeUsd: number,
  entry: number,
  close: number,
): number {
  const n = notionalUsd(stakeUsd);
  const move = (close / entry - 1) * (side === "long" ? 1 : -1);
  return n * move - n * ROUND_TRIP_FEE_RATE;
}

/**
 * Where a held trade sells itself: the chip-weighted close, but never short of
 * break-even after fees. Null when no chips are placed.
 */
export function holdTarget(
  side: Side,
  edges: number[],
  chips: number[],
  entry: number,
): number | null {
  const e = expectedClose(edges, chips);
  if (e === null) return null;
  const even = breakEven(side, entry);
  return side === "long" ? Math.max(e, even) : Math.min(e, even);
}

/** The price past which the trade is in profit after fees. */
export function breakEven(side: Side, entry: number): number {
  return entry * (1 + (side === "long" ? 1 : -1) * ROUND_TRIP_FEE_RATE);
}

/**
 * Board points for a closed round: how much better the spread was than putting
 * the chips evenly on every band. 0 is the even spread; all chips on the right
 * band is 86, all on a wrong one is -114.
 */
export function boardPoints(chips: number[], closedBand: number): number {
  const total = placed(chips);
  if (total <= 0) return 0;
  const q = chips.map((c) => c / total);
  const score = 2 * q[closedBand] - q.reduce((a, x) => a + x * x, 0);
  return Math.round(100 * (score - 1 / BANDS));
}

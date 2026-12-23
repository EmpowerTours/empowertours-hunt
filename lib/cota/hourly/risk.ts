// What a player is exposed to on Hyperliquid right now, worked out from three
// public reads: the account state, its recent fills and the order book.
//
// The headline is what selling NOW would leave, not the gain against the mid
// price. A player cannot sell at the mid: they sell into the bids, having paid
// a fee to open and paying another to leave.

/** Hyperliquid's taker fee, which a sell-now pays. */
export const TAKER_FEE_RATE = 0.00045;

export interface Level {
  px: number;
  sz: number;
}
export interface Book {
  bids: Level[];
  asks: Level[];
}

/** An l2Book answer as numbers; levels that are not usable are dropped. */
export function parseBook(answer: unknown): Book {
  const levels = (answer as { levels?: unknown } | null)?.levels;
  const side = (rows: unknown): Level[] =>
    Array.isArray(rows)
      ? rows
          .map((r) => {
            const row = r as { px?: unknown; sz?: unknown };
            return { px: Number(row.px), sz: Number(row.sz) };
          })
          .filter((l) => l.px > 0 && l.sz > 0)
      : [];
  const both = Array.isArray(levels) ? levels : [];
  return { bids: side(both[0]), asks: side(both[1]) };
}

/**
 * The average price `size` would fill at against `levels`, best first. Null
 * when the book shown cannot absorb it: an unknown is not a price.
 */
export function fillPrice(levels: Level[], size: number): number | null {
  if (!(size > 0)) return null;
  let left = size;
  let cost = 0;
  for (const l of levels) {
    const take = Math.min(left, l.sz);
    cost += take * l.px;
    left -= take;
    if (left <= 1e-12) return cost / size;
  }
  return null;
}

export interface OpenPosition {
  coin: string;
  side: "long" | "short";
  size: number;
  entry: number;
  leverage: number;
  notionalUsd: number;
  /** Gain or loss against the mark, before any fee. What other screens show. */
  markPnlUsd: number;
  /** Null when Hyperliquid gives none (for example, fully collateralised). */
  liquidation: number | null;
}

export interface Account {
  valueUsd: number;
  freeUsd: number;
  positions: OpenPosition[];
}

/** A clearinghouseState answer. Throws when it is not one. */
export function parseAccount(answer: unknown): Account {
  const a = answer as {
    marginSummary?: { accountValue?: unknown };
    withdrawable?: unknown;
    assetPositions?: unknown;
  } | null;
  const valueUsd = Number(a?.marginSummary?.accountValue);
  const freeUsd = Number(a?.withdrawable);
  if (
    !Number.isFinite(valueUsd) ||
    !Number.isFinite(freeUsd) ||
    !Array.isArray(a?.assetPositions)
  )
    throw new Error("not an account state");
  const positions: OpenPosition[] = [];
  for (const row of a.assetPositions as {
    position?: Record<string, unknown>;
  }[]) {
    const p = row?.position;
    const signed = Number(p?.szi);
    const entry = Number(p?.entryPx);
    if (!p || !Number.isFinite(signed) || signed === 0 || !(entry > 0))
      continue;
    const liq = Number(p.liquidationPx);
    positions.push({
      coin: String(p.coin),
      side: signed > 0 ? "long" : "short",
      size: Math.abs(signed),
      entry,
      leverage: Number((p.leverage as { value?: unknown } | undefined)?.value),
      notionalUsd: Number(p.positionValue),
      markPnlUsd: Number(p.unrealizedPnl),
      liquidation: p.liquidationPx != null && liq > 0 ? liq : null,
    });
  }
  return { valueUsd, freeUsd, positions };
}

interface FeeFill {
  coin?: unknown;
  time?: unknown;
  dir?: unknown;
  fee?: unknown;
  startPosition?: unknown;
}

/**
 * Fees already paid on the position now open in `coin`: every fill since the
 * account was last flat in it. Null when the fills shown do not reach back to
 * that point, so the caller can say "unknown" and not "zero".
 */
export function feesPaidOnOpen(fills: unknown, coin: string): number | null {
  if (!Array.isArray(fills)) return null;
  const rows = (fills as FeeFill[])
    .filter((f) => f.coin === coin)
    .sort((a, b) => Number(b.time) - Number(a.time));
  let fees = 0;
  for (const f of rows) {
    const fee = Number(f.fee);
    if (!Number.isFinite(fee)) return null;
    fees += fee;
    if (Number(f.startPosition) === 0 && String(f.dir).startsWith("Open"))
      return fees;
  }
  return null;
}

export interface CloseNow {
  /** The average price a sell-now would get, from the book. */
  exit: number;
  /** After the fee to leave and the fees already paid. */
  netUsd: number;
  /** netUsd against the position's size in dollars, in basis points. */
  netBps: number;
}

/**
 * What selling `p` right now would leave. Null when the book cannot fill it
 * or the fees already paid are unknown.
 */
export function closeNow(
  p: OpenPosition,
  book: Book,
  feesPaidUsd: number | null,
): CloseNow | null {
  if (feesPaidUsd === null) return null;
  const exit = fillPrice(p.side === "long" ? book.bids : book.asks, p.size);
  if (exit === null) return null;
  const gross = (exit - p.entry) * p.size * (p.side === "long" ? 1 : -1);
  const netUsd = gross - exit * p.size * TAKER_FEE_RATE - feesPaidUsd;
  const base = p.entry * p.size;
  return { exit, netUsd, netBps: (netUsd / base) * 10_000 };
}

export interface RiskPosition extends OpenPosition {
  closeNow: CloseNow | null;
}

export interface Risk {
  wallet: string;
  valueUsd: number;
  freeUsd: number;
  positions: RiskPosition[];
}

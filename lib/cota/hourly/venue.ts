// Read-only facts from Hyperliquid for the hourly board: the BTC price, and
// what a player's trade actually did. Public data, fetched on the server so
// the screen needs no third-party connection of its own.

const INFO_URL = "https://api.hyperliquid.xyz/info";
export const COIN = "BTC";

async function info(body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`hyperliquid ${res.status}`);
  return res.json();
}

/** The BTC mid price now. */
export async function btcMid(): Promise<number> {
  const mids = (await info({ type: "allMids" })) as Record<string, string>;
  const mid = Number(mids?.[COIN]);
  if (!(mid > 0)) throw new Error("no BTC price");
  return mid;
}

export interface Fill {
  coin: string;
  px: string;
  sz: string;
  time: number;
  dir: string;
  closedPnl: string;
  fee: string;
}

export async function fillsSince(
  wallet: string,
  sinceMs: number,
): Promise<Fill[]> {
  const rows = await info({
    type: "userFillsByTime",
    user: wallet,
    startTime: sinceMs,
  });
  return Array.isArray(rows) ? (rows as Fill[]) : [];
}

export interface TradeResult {
  /** True once everything the trade opened has been sold. */
  closed: boolean;
  entry: number;
  exit: number | null;
  /** Dollars of BTC bought or sold short at the open. */
  notionalUsd: number;
  /** Price gain or loss before fees, on what has been closed. */
  grossUsd: number;
  feesUsd: number;
  /** grossUsd minus every fee paid so far, open included. */
  netUsd: number;
}

const avg = (rows: Fill[]) => {
  const size = rows.reduce((a, r) => a + Number(r.sz), 0);
  return size > 0
    ? rows.reduce((a, r) => a + Number(r.px) * Number(r.sz), 0) / size
    : 0;
};

/**
 * What one trade did, from the account's fills since just before it opened.
 * Null when no opening BTC fill is in `fills`. Only the first trade in the
 * window is read: fills after it has fully closed belong to a later trade.
 */
export function summarise(fills: Fill[]): TradeResult | null {
  const rows = fills
    .filter((f) => f.coin === COIN)
    .sort((a, b) => a.time - b.time);
  const start = rows.findIndex((f) => f.dir.startsWith("Open"));
  if (start < 0) return null;
  const opens: Fill[] = [];
  const closes: Fill[] = [];
  let openSize = 0;
  let closedSize = 0;
  for (const f of rows.slice(start)) {
    const closedAll = openSize > 0 && closedSize >= openSize - 1e-12;
    if (closedAll) break;
    if (f.dir.startsWith("Open")) {
      opens.push(f);
      openSize += Number(f.sz);
    } else if (f.dir.startsWith("Close")) {
      closes.push(f);
      closedSize += Number(f.sz);
    }
  }
  const grossUsd = closes.reduce((a, f) => a + Number(f.closedPnl), 0);
  const feesUsd = [...opens, ...closes].reduce((a, f) => a + Number(f.fee), 0);
  const entry = avg(opens);
  return {
    closed: closedSize >= openSize - 1e-12,
    entry,
    exit: closes.length > 0 ? avg(closes) : null,
    notionalUsd: entry * openSize,
    grossUsd,
    feesUsd,
    netUsd: grossUsd - feesUsd,
  };
}

/** The account's balance and open positions (raw; see ./risk.ts parseAccount). */
export const accountState = (wallet: string) =>
  info({ type: "clearinghouseState", user: wallet });

/** The order book for `coin` (raw; see ./risk.ts parseBook). */
export const orderBook = (coin: string) => info({ type: "l2Book", coin });

/** The account's most recent fills, any coin (raw). */
export const recentFills = (wallet: string) =>
  info({ type: "userFills", user: wallet });

/** 5-minute candles for `coin` between two moments (raw; see ./agent.ts parseCandles). */
export const candles5m = (coin: string, startMs: number, endMs: number) =>
  info({
    type: "candleSnapshot",
    req: { coin, interval: "5m", startTime: startMs, endTime: endMs },
  });

// Every Hyperliquid fill of one account, read from the public `userFills` feed,
// plus the totals a results screen shows first. Pure: the route fetches, this
// parses, so every edge (empty, malformed rows, odd fee tokens) is unit-tested
// without a network.

export const HL_EXPLORER = "https://app.hyperliquid.xyz/explorer";

/** Most recent fills Hyperliquid returns for `userFills`. */
export const HL_FILLS_CAP = 2000;

export interface HlFill {
  /** Unique per fill (tid), or a fallback built from the row. */
  id: string;
  coin: string;
  /** Hyperliquid's own words: "Open Long", "Close Short", "Buy", ... */
  dir: string;
  side: "buy" | "sell" | null;
  px: number;
  sz: number;
  /** px * sz, in USD. */
  notionalUsd: number;
  feeUsd: number;
  feeToken: string;
  /** False when the fee was charged in something other than a USD stablecoin. */
  feeInUsd: boolean;
  closedPnlUsd: number;
  /** closedPnl minus the fee, when the fee is in USD. */
  netUsd: number;
  timeMs: number;
  hash: string | null;
  txUrl: string | null;
}

export interface HlFillsSummary {
  fillCount: number;
  /** Sum of closedPnl: price gain or loss on what was closed, before fees. */
  realisedUsd: number;
  feesUsd: number;
  /** realisedUsd minus feesUsd. */
  netUsd: number;
}

export interface HlFillsResult {
  fills: HlFill[];
  summary: HlFillsSummary;
  /** True when Hyperliquid returned its maximum, so older fills are missing. */
  capped: boolean;
}

const USD_TOKENS = new Set(["USDC", "USDC0", "USDT", "USDT0", "USDE", "USD"]);
const ZERO_HASH = /^0x0+$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Round away binary float dust so totals print as the cents they are. */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function parseRow(row: unknown, i: number): HlFill | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const coin = typeof r.coin === "string" ? r.coin.trim() : "";
  const px = num(r.px);
  const sz = num(r.sz);
  const time = num(r.time);
  if (!coin || px === null || sz === null || time === null) return null;
  if (px < 0 || sz < 0 || time <= 0) return null;

  const fee = num(r.fee) ?? 0;
  const closedPnl = num(r.closedPnl) ?? 0;
  const feeToken =
    typeof r.feeToken === "string" && r.feeToken ? r.feeToken : "USDC";
  const feeInUsd = USD_TOKENS.has(feeToken.toUpperCase());
  const feeUsd = feeInUsd ? fee : 0;
  const side = r.side === "B" ? "buy" : r.side === "A" ? "sell" : null;
  const dir =
    typeof r.dir === "string" && r.dir.trim()
      ? r.dir.trim()
      : side === "buy"
        ? "Buy"
        : side === "sell"
          ? "Sell"
          : "";
  const hash =
    typeof r.hash === "string" &&
    TX_HASH.test(r.hash) &&
    !ZERO_HASH.test(r.hash)
      ? r.hash
      : null;
  const tid = num(r.tid);

  return {
    id: tid !== null ? String(tid) : [time, coin, r.oid ?? i, i].join("-"),
    coin,
    dir,
    side,
    px,
    sz,
    notionalUsd: round6(px * sz),
    feeUsd: fee,
    feeToken,
    feeInUsd,
    closedPnlUsd: closedPnl,
    netUsd: round6(closedPnl - feeUsd),
    timeMs: time,
    hash,
    txUrl: hash ? HL_EXPLORER + "/tx/" + hash : null,
  };
}

/**
 * Parse a `userFills` response. Rows that are not usable fills (no coin,
 * price, size or time) are dropped rather than shown as zeros. Newest first.
 * Throws when the body is not a list at all, which means the feed answered
 * something other than fills.
 */
export function parseUserFills(body: unknown): HlFillsResult {
  if (!Array.isArray(body)) throw new Error("hyperliquid fills: not a list");
  const fills = body
    .map(parseRow)
    .filter((f): f is HlFill => f !== null)
    .sort((a, b) => b.timeMs - a.timeMs);

  const realisedUsd = round6(fills.reduce((s, f) => s + f.closedPnlUsd, 0));
  const feesUsd = round6(
    fills.reduce((s, f) => s + (f.feeInUsd ? f.feeUsd : 0), 0),
  );
  return {
    fills,
    summary: {
      fillCount: fills.length,
      realisedUsd,
      feesUsd,
      netUsd: round6(realisedUsd - feesUsd),
    },
    capped: body.length >= HL_FILLS_CAP,
  };
}

export function accountExplorerUrl(wallet: string): string {
  return HL_EXPLORER + "/address/" + wallet.toLowerCase();
}

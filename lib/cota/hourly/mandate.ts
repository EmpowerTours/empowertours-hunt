// The hourly board's line to Mandate, the service that holds the player's
// signed limit and trading key and places their trades on Hyperliquid.
//
// The browser never talks to Mandate directly: every call goes through
// /api/cota/hourly/mandate/..., which knows who is signed in and where they
// are. Only the calls named here are forwarded, and the terms of a new limit
// are clamped here so a changed request body cannot sign something this
// product does not offer (another market, more size, a different fee).
//
// Mandate itself checks every signature against the limit's own wallet, so a
// forwarded call can only ever act for the wallet that signed.

export const MANDATE_URL_ENV = "MANDATE_URL";

export function mandateUrl(
  raw: string | undefined = process.env[MANDATE_URL_ENV],
): string | null {
  const url = raw?.trim().replace(/\/+$/, "");
  return url && /^https?:\/\//.test(url) ? url : null;
}

/**
 * The limit this product signs. Dollars are dollars of BTC, not of stake. The
 * player chooses the daily loss and how many days it lasts; the rest is fixed.
 *
 * Mandate keeps the same list of lengths and refuses any other, so a new one
 * goes there first. Nothing shorter than 3 days: an open trade waits for its
 * price, and one still open at the end cannot be sold until the next limit is
 * signed. Nothing longer than 30: the trading key lives as long as the limit.
 */
export const LIMIT = {
  market: "BTC",
  maxNotionalUsd: 100,
  maxLeverage: 3,
  maxTradesPerDay: 6,
  daysDefault: 7,
  daysChoices: [3, 7, 14, 30],
  maxBuilderFeeBps: 2,
  lossChoicesUsd: [5, 10, 25],
} as const;

/**
 * The one automatic rule this product signs: $20 of BTC at 2x, one trade at a
 * time. The player chooses the profit to wait for and nothing else.
 */
export const RULE = {
  notionalUsd: 20,
  leverage: 2,
  targetChoicesBps: [20, 30, 50, 100],
  maxTradesPerDay: LIMIT.maxTradesPerDay,
} as const;

/** Asks Mandate for the signed-in wallet's own limit; see `minePath`. */
export const MINE = "hl/mine";
export const minePath = (wallet: string) => `hl/latest/${wallet}`;

export type Call = { method: "GET" | "POST"; opens: boolean };

const DIGEST = /^(0x)?[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * Whether `path` (the part after /api/) may be forwarded, and whether it can
 * put money at risk. `opens` calls need the real-money and country checks;
 * the rest get money out or only read.
 */
export function classify(method: string, path: string): Call | null {
  if (method === "POST") {
    if (
      [
        "typed-data",
        "sign",
        "hl/agent/payload",
        "hl/agent/complete",
        "hl/fee/payload",
        "hl/fee/complete",
        "hl/order/payload",
        "hl/order/complete",
        "hl/auto/payload",
        "hl/auto/complete",
      ].includes(path)
    )
      return { method, opens: true };
    if (
      [
        "hl/close/payload",
        "hl/close/complete",
        "hl/stop/payload",
        "hl/stop/complete",
        "hl/auto/stop/payload",
        "hl/auto/stop/complete",
        "hl/take/payload",
        "hl/take/complete",
      ].includes(path)
    )
      return { method, opens: false };
    return null;
  }
  if (method === "GET") {
    // The caller's own limit: the route fills in the wallet from the session.
    if (path === MINE) return { method, opens: false };
    const [a, b, c, ...rest] = path.split("/");
    if (rest.length > 0 || a !== "hl") return null;
    if ((b === "status" || b === "auto") && c && DIGEST.test(c))
      return { method, opens: false };
    if (b === "account" && c && ADDRESS.test(c))
      return { method, opens: false };
    return null;
  }
  return null;
}

export class BadRequest extends Error {}

const DAY_S = 86_400;

/** A length in days this product offers, or BadRequest. */
function offeredDays(days: unknown): number {
  if (
    typeof days !== "number" ||
    !(LIMIT.daysChoices as readonly number[]).includes(days)
  )
    throw new BadRequest("days is not one of the choices");
  return days;
}

const sameAddress = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * The body to forward for `path`, with everything the player does not choose
 * fixed here. Throws BadRequest for a body this product would never send.
 */
export function shapeBody(
  path: string,
  body: unknown,
  wallet: string,
): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw new BadRequest("body must be an object");
  const b = body as Record<string, unknown>;

  if (path === "typed-data") {
    const loss = Number(b.max_daily_loss_usd);
    if (!(LIMIT.lossChoicesUsd as readonly number[]).includes(loss))
      throw new BadRequest("max_daily_loss_usd is not one of the choices");
    // A page from before there was a choice names no length: it still means 7 days.
    const days = offeredDays(b.days === undefined ? LIMIT.daysDefault : b.days);
    // Everything else is ours to set, and the account is the caller's own.
    return {
      account: wallet,
      market: LIMIT.market,
      max_notional_usd: LIMIT.maxNotionalUsd,
      max_leverage: LIMIT.maxLeverage,
      max_trades_per_day: LIMIT.maxTradesPerDay,
      max_total_trades: LIMIT.maxTradesPerDay * days,
      max_builder_fee_bps: LIMIT.maxBuilderFeeBps,
      max_daily_loss_usd: loss,
      days,
    };
  }
  if (path === "sign") {
    const m = b.mandate as Record<string, unknown> | undefined;
    if (!m || !sameAddress(m.account, wallet))
      throw new BadRequest("that limit is for another wallet");
    if (
      !Array.isArray(m.markets) ||
      m.markets.length !== 1 ||
      m.markets[0] !== LIMIT.market
    )
      throw new BadRequest("that limit is for another market");
    if (
      Number(m.max_builder_fee_bps) !== LIMIT.maxBuilderFeeBps ||
      Number(m.max_notional_usd) > LIMIT.maxNotionalUsd ||
      Number(m.max_leverage) > LIMIT.maxLeverage
    )
      throw new BadRequest("those are not this product's terms");
    // Read off the signed times, not off what was asked for.
    const days = offeredDays(
      (Number(m.not_after) - Number(m.not_before)) / DAY_S,
    );
    if (!(Number(m.max_total_trades) <= LIMIT.maxTradesPerDay * days))
      throw new BadRequest("those are not this product's terms");
    return { mandate: m, signature: b.signature };
  }
  if (path === "hl/order/payload") {
    return {
      digest: b.digest,
      side: b.side,
      notional_usd: b.notional_usd,
      leverage: b.leverage,
      close_at: b.close_at,
      hold: b.hold === true,
      // Only a held trade carries a target, and only a real price.
      ...(b.hold === true &&
      typeof b.target_price === "number" &&
      Number.isFinite(b.target_price) &&
      b.target_price > 0
        ? { target_price: b.target_price }
        : {}),
    };
  }
  if (path === "hl/auto/payload") {
    const bps = b.target_bps;
    if (
      typeof bps !== "number" ||
      !(RULE.targetChoicesBps as readonly number[]).includes(bps)
    )
      throw new BadRequest("target_bps is not one of the choices");
    if (!Number.isInteger(b.not_after) || (b.not_after as number) <= 0)
      throw new BadRequest("not_after is a time in seconds");
    // The size, the leverage and the daily count are ours to set.
    return {
      digest: b.digest,
      notional_usd: RULE.notionalUsd,
      leverage: RULE.leverage,
      target_bps: bps,
      max_trades_per_day: RULE.maxTradesPerDay,
      not_after: b.not_after,
    };
  }
  if (path === "hl/take/payload") return { digest: b.digest, order: b.order };
  if (path === "hl/auto/stop/payload")
    return { digest: b.digest, release: b.release === true };
  return b;
}

export interface Forwarded {
  status: number;
  body: unknown;
}

/** Send one classified call to Mandate. A dead or slow Mandate reads as 502. */
export async function forward(
  base: string,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<Forwarded> {
  try {
    const res = await fetch(`${base}/api/${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return {
        status: 502,
        body: { error: "the trading service sent something unreadable" },
      };
    }
  } catch {
    return {
      status: 502,
      body: { error: "the trading service did not answer" },
    };
  }
}

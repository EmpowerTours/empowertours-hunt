"use client";

// The browser half of the hourly board: the calls it makes and the passkey
// signatures it gives. Every signature is over typed data Mandate built, read
// back on the screen before the player confirms; the key that signs exists
// only for the length of one action and is ended in a finally.

import type { LocalAccount } from "viem";
import { signInAccount } from "@/lib/auth/passkey";
import type { Side } from "./round";
import type { FundQuote, Origin } from "./fund";
import type { TradeResult } from "./venue";

import { lastsDays, limitOver, limitState } from "./limit";
import type { Risk } from "./risk";
import type { AgentStatus, Replay } from "./agent";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message);
  }
}

async function read<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  if (!res.ok)
    throw new ApiError(
      body.error ?? "something went wrong",
      res.status,
      body.reason,
    );
  return body as T;
}

const get = <T>(url: string) =>
  fetch(url, { cache: "no-store" }).then((r) => read<T>(r));
const post = <T>(url: string, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => read<T>(r));

const mandate = (path: string) => `/api/cota/hourly/mandate/${path}`;

export interface Access {
  open: boolean;
  reason: "real_money_closed" | "country_blocked" | null;
  country: string | null;
  ready: boolean;
  wallet: string;
  /** Whether this wallet may fund with MON; absent from an older server. */
  monFunding?: boolean;
}

export interface OpenOrder {
  id: string;
  at: number;
  close_at: number;
  hold: boolean;
  is_buy: boolean;
  size: number;
  price: number;
  /** The price a held trade waits for, when it was placed with one. */
  target_price?: number;
}

/** A trade an earlier, ended limit of this wallet left open. */
export interface LeftoverOrder {
  id: string;
  at: number;
  is_buy: boolean;
  size: number;
  price: number;
  target_price: number | null;
}

export interface Status {
  stopped: boolean;
  key_present: boolean;
  account_value_usd: number;
  trades_today: number;
  lost_today_usd?: number;
  max_daily_loss_usd?: number;
  /** Dollars of position open under this limit now. */
  in_use_usd?: number;
  open_orders: OpenOrder[];
  /** What this limit may take over; absent from a Mandate that cannot do that. */
  leftover_orders?: LeftoverOrder[];
  mandate: {
    not_after: number;
    max_notional_usd?: number;
    max_trades_per_day?: number;
  };
}

export const getAccess = () => get<Access>("/api/cota/hourly/access");
export const getStatus = (digest: string) =>
  get<Status>(mandate(`hl/status/${digest}`));
export const getBalance = (wallet: string) =>
  get<{ account_value_usd: number }>(mandate(`hl/account/${wallet}`)).then(
    (b) => b.account_value_usd,
  );
export const getRisk = () => get<Risk>("/api/cota/hourly/risk");
export const getMarket = (sinceMs?: number) =>
  get<{ btc: number; trade?: TradeResult | null }>(
    `/api/cota/hourly/market${sinceMs ? `?since=${sinceMs}` : ""}`,
  );
export const getFundQuote = (origin: Origin, amount: number) =>
  post<FundQuote>("/api/cota/hourly/fund", { origin, amount });

interface Typed {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

const sign = (account: LocalAccount, typed: Typed) =>
  // Mandate builds the typed data and the verifier reads the same bytes back,
  // so it is signed exactly as given.
  account.signTypedData(typed as Parameters<LocalAccount["signTypedData"]>[0]);

/** Run `work` with the passkey's account, and end the key whatever happens. */
async function withPasskey<T>(
  work: (account: LocalAccount) => Promise<T>,
): Promise<T> {
  const passkey = await signInAccount();
  try {
    return await work(passkey.account);
  } finally {
    passkey.session.end();
  }
}

export type EnrolStep = "limit" | "key" | "fee";

/**
 * Sign the limit, approve the trading key and approve the fee ceiling: three
 * signatures under one passkey prompt. `onStep` fires as each one lands.
 * Returns the limit's digest. Refuses to sign a limit that does not last the
 * `days` the player picked.
 */
export function enrol(
  { lossUsd, days }: { lossUsd: number; days: number },
  onStep: (done: EnrolStep) => void,
): Promise<string> {
  return withPasskey(async (account) => {
    const td = await post<{ mandate: unknown; typed_data: Typed }>(
      mandate("typed-data"),
      { max_daily_loss_usd: lossUsd, days },
    );
    if (!lastsDays(td.typed_data.message, days))
      throw new ApiError("the limit came back with another length", 409);
    const { digest } = await post<{ digest: string }>(mandate("sign"), {
      mandate: td.mandate,
      signature: await sign(account, td.typed_data),
    });
    onStep("limit");
    const key = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/agent/payload"),
      { digest },
    );
    await post(mandate("hl/agent/complete"), {
      digest,
      attempt: key.attempt,
      signature: await sign(account, key.typed_data),
    });
    onStep("key");
    const fee = await post<{
      needed?: boolean;
      attempt?: string;
      typed_data?: Typed;
    }>(mandate("hl/fee/payload"), { digest });
    if (fee.attempt && fee.typed_data)
      await post(mandate("hl/fee/complete"), {
        digest,
        attempt: fee.attempt,
        signature: await sign(account, fee.typed_data),
      });
    onStep("fee");
    return digest;
  });
}

export interface Placed {
  id: string;
  size: number;
  price: number;
}

/** Sign and place one trade. Throws ApiError with Mandate's reason when it is refused. */
export function placeTrade(o: {
  digest: string;
  side: Side;
  notionalUsd: number;
  leverage: number;
  closeAtS: number;
  hold: boolean;
  /** Held trades only: the price it waits for before selling itself. */
  targetPrice?: number | null;
}): Promise<Placed> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/order/payload"),
      {
        digest: o.digest,
        side: o.side,
        notional_usd: o.notionalUsd,
        leverage: o.leverage,
        close_at: o.closeAtS,
        hold: o.hold,
        ...(o.hold && o.targetPrice ? { target_price: o.targetPrice } : {}),
      },
    );
    const done = await post<
      Placed & { filled?: boolean; error?: string | null }
    >(mandate("hl/order/complete"), {
      digest: o.digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
    if (!done.filled)
      throw new ApiError(
        done.error || "the exchange did not fill the order",
        409,
      );
    return { id: done.id, size: Number(done.size), price: Number(done.price) };
  });
}

/** Sign a sell-now for one open trade. Resolves false when the exchange did not fill it. */
export function sellNow(digest: string, orderId: string): Promise<boolean> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/close/payload"),
      {
        digest,
        order: orderId,
      },
    );
    const out = await post<{ ok: boolean }>(mandate("hl/close/complete"), {
      digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
    return out.ok;
  });
}

/** Stop the limit: the trading key is destroyed and revoked on Hyperliquid. */
export function stopTrading(digest: string): Promise<void> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/stop/payload"),
      { digest },
    );
    await post(mandate("hl/stop/complete"), {
      digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
  });
}

// ------------------------------------------------------------------ the agent

export const getAgent = (digest: string) =>
  get<AgentStatus>(mandate(`hl/auto/${digest}`));
/** The signed-in wallet's own usable limit, wherever it was signed. */
export const getMine = () =>
  get<{ digest: string; not_after: number }>(mandate("hl/mine"));
/**
 * Once the limit this phone remembers is over: a usable one the same wallet
 * signed on another phone, or null. Mandate's answer alone is not enough, since
 * it also names a limit whose signing broke off before its key was approved.
 */
export async function getNewerLimit(over: string): Promise<string | null> {
  const mine = await getMine().catch(() => null);
  if (!mine || mine.digest === over) return null;
  const status = await getStatus(mine.digest).catch(() => null);
  return status && !limitOver(limitState(status, Date.now()))
    ? mine.digest
    : null;
}
export const getReplay = (bps: number) =>
  get<Replay>(`/api/cota/hourly/agent/replay?bps=${bps}`);

/** Sign the rule that lets the agent trade inside the limit. */
export function startAgent(o: {
  digest: string;
  targetBps: number;
  notAfterS: number;
}): Promise<void> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/auto/payload"),
      { digest: o.digest, target_bps: o.targetBps, not_after: o.notAfterS },
    );
    await post(mandate("hl/auto/complete"), {
      digest: o.digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
  });
}

/**
 * Turn the agent off. `release` leaves its open trade to the player;
 * `sellOrderId` sells that trade now, under the same passkey prompt.
 * Resolves false only when a requested sale did not fill.
 */
export function stopAgent(o: {
  digest: string;
  release?: boolean;
  sellOrderId?: string;
}): Promise<boolean> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/auto/stop/payload"),
      { digest: o.digest, release: o.release === true },
    );
    await post(mandate("hl/auto/stop/complete"), {
      digest: o.digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
    if (!o.sellOrderId) return true;
    const c = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/close/payload"),
      { digest: o.digest, order: o.sellOrderId },
    );
    const out = await post<{ ok: boolean }>(mandate("hl/close/complete"), {
      digest: o.digest,
      attempt: c.attempt,
      signature: await sign(account, c.typed_data),
    });
    return out.ok;
  });
}

/**
 * Let this limit sell a trade an ended one left open. One signature hands the
 * trade over, to wait for its price; with `sell`, a second one under the same
 * passkey prompt sells it now. Resolves false only when that sale did not fill.
 */
export function takeOver(o: {
  digest: string;
  orderId: string;
  sell: boolean;
}): Promise<boolean> {
  return withPasskey(async (account) => {
    const p = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/take/payload"),
      { digest: o.digest, order: o.orderId },
    );
    await post(mandate("hl/take/complete"), {
      digest: o.digest,
      attempt: p.attempt,
      signature: await sign(account, p.typed_data),
    });
    if (!o.sell) return true;
    const c = await post<{ attempt: string; typed_data: Typed }>(
      mandate("hl/close/payload"),
      { digest: o.digest, order: o.orderId },
    );
    const out = await post<{ ok: boolean }>(mandate("hl/close/complete"), {
      digest: o.digest,
      attempt: c.attempt,
      signature: await sign(account, c.typed_data),
    });
    return out.ok;
  });
}

// ------------------------------------------------------------------ what this phone remembers

export interface Pick {
  orderId: string;
  side: Side;
  stakeUsd: number;
  entry: number;
  size: number;
  chips: number[];
  edges: number[];
  closesAt: number;
  hold: boolean;
  placedAt: number;
  /** The held trade's target as sent, kept for when the status cannot be read. */
  targetPrice?: number;
}

export interface Saved {
  digest?: string;
  lossUsd?: number;
  pick?: Pick;
}

const key = (wallet: string) => `cota.hourly.v1:${wallet.toLowerCase()}`;

export function load(wallet: string): Saved {
  try {
    const raw = window.localStorage.getItem(key(wallet));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Saved)
      : {};
  } catch {
    return {};
  }
}

export function save(wallet: string, saved: Saved): void {
  try {
    window.localStorage.setItem(key(wallet), JSON.stringify(saved));
  } catch {
    // Private mode or a full disk: the board still works for this visit.
  }
}

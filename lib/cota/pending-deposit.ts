// ---------------------------------------------------------------------------
// A swap that landed whose deposit has not: the record that stops a retry from
// swapping again.
//
// An Invest is swap -> deposit -> (leash) -> trade. If the swap goes through and
// the deposit then fails, the hunter holds AUSD that was bought for Perpl. Since
// savings arrived, that AUSD cannot be told apart from the savings next to it,
// and a retry used to plan a whole new swap. This record is what tells them
// apart: it names the swap and the Perpl share of its AUSD, and the retry
// deposits exactly that, once, without swapping.
//
// ONLY THE RECORDED SHARE MAY BE USED. The amount can only ever be the Perpl
// part of one swap's delivery (or, if that could not be measured, the part the
// swap's own minimum guaranteed). Savings are never in it.
//
// Per wallet, in this browser (localStorage), with an in-memory copy so a
// browser that refuses storage still survives a retry in the same tab.
// ---------------------------------------------------------------------------

export interface PendingDeposit {
  v: 1;
  /** The swap that bought this AUSD. */
  swapTxHash: string;
  /** The Perpl share still to deposit, 6dp, as a decimal string. */
  perplAusd6: string;
  /** What that swap left in the wallet as savings, 6dp. Information only. */
  savingsAusd6: string;
  createdAt: number;
}

const memory = new Map<string, PendingDeposit>();

export function pendingKey(address: string | null | undefined): string {
  return `cota.oneclick.pendingDeposit.${(address ?? "none").toLowerCase()}`;
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // storage access itself can throw when site data is blocked
  }
}

function valid(x: unknown): x is PendingDeposit {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  if (r.v !== 1 || typeof r.swapTxHash !== "string") return false;
  if (typeof r.perplAusd6 !== "string" || !/^\d+$/.test(r.perplAusd6))
    return false;
  if (typeof r.savingsAusd6 !== "string" || !/^\d+$/.test(r.savingsAusd6))
    return false;
  return BigInt(r.perplAusd6) > 0n && typeof r.createdAt === "number";
}

export function readPending(address: string): PendingDeposit | null {
  const key = pendingKey(address);
  try {
    const raw = store()?.getItem(key) ?? null;
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (valid(parsed)) return parsed;
    }
  } catch {
    // Corrupt JSON: fall through to the in-memory copy, then to "none".
  }
  const m = memory.get(key);
  return m && valid(m) ? m : null;
}

/** Never throws: a failed write leaves the in-memory copy, which still helps. */
export function writePending(address: string, rec: PendingDeposit): void {
  const key = pendingKey(address);
  memory.set(key, rec);
  try {
    store()?.setItem(key, JSON.stringify(rec));
  } catch {
    // Quota or private mode. The memory copy stands.
  }
}

export function clearPending(address: string): void {
  const key = pendingKey(address);
  memory.delete(key);
  try {
    store()?.removeItem(key);
  } catch {
    // Nothing to do; the record is only advisory.
  }
}

/**
 * The record, but only if the wallet still holds that much AUSD.
 *
 * If it holds less, the AUSD went somewhere else (a manual deposit, a transfer)
 * and what is left may be savings. Using it would be guessing, so the record is
 * treated as spent.
 */
export function usablePending(
  rec: PendingDeposit | null,
  walletAusd6: bigint,
): PendingDeposit | null {
  if (rec === null) return null;
  return walletAusd6 >= BigInt(rec.perplAusd6) ? rec : null;
}

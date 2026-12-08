// ---------------------------------------------------------------------------
// Savings: the share of each Invest's AUSD that stays in the wallet.
//
// An Invest swaps MON to AUSD once. A savings percentage of the AUSD that
// arrives is left in the wallet, untouched, and the rest goes to Perpl. The
// AUSD the wallet already held before the press is never part of it: savings
// pile up, and nothing here (or in the deposit that follows) reaches for them.
//
// Pure. Integer maths only, in basis points, so the split the screen shows and
// the split the deposit uses are the same function.
// ---------------------------------------------------------------------------

/** Savings default: 10% of the AUSD each Invest receives. */
export const DEFAULT_SAVINGS_PCT = 10;
/** Highest setting. Half of every swap is already a lot to hold back. */
export const MAX_SAVINGS_PCT = 50;

/** localStorage key, one per wallet: the setting belongs to the wallet. */
export function savingsKey(address: string | null | undefined): string {
  return `cota.oneclick.savingsPct.${(address ?? "none").toLowerCase()}`;
}

/** A whole percent in [0, MAX_SAVINGS_PCT]; anything unusable is the default. */
export function clampSavingsPct(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_SAVINGS_PCT;
  return Math.min(MAX_SAVINGS_PCT, Math.max(0, Math.round(n)));
}

/** Turns whatever localStorage held into a setting; `undefined` is "never set". */
export function reviveSavingsPct(stored: unknown): number {
  return clampSavingsPct(stored);
}

export function savingsBpsFromPct(pct: number): bigint {
  return BigInt(clampSavingsPct(pct)) * 100n;
}

/**
 * Split the AUSD a swap delivered. Savings round DOWN, so the Perpl part
 * (everything that is not savings) is never a unit short of what was sized.
 */
export function splitAusd(
  total6: bigint,
  savingsBps: bigint,
): { savings6: bigint; deposit6: bigint } {
  if (total6 <= 0n) return { savings6: 0n, deposit6: 0n };
  if (savingsBps < 0n || savingsBps >= 10_000n) {
    throw new RangeError("savingsBps must be in [0, 10000)");
  }
  const savings6 = (total6 * savingsBps) / 10_000n;
  return { savings6, deposit6: total6 - savings6 };
}

/**
 * The least AUSD a swap must deliver so that, after the savings cut, at least
 * `deposit6` is left for Perpl. Rounds up; splitAusd(result).deposit6 >= deposit6.
 */
export function grossForDeposit(deposit6: bigint, savingsBps: bigint): bigint {
  if (savingsBps < 0n || savingsBps >= 10_000n) {
    throw new RangeError("savingsBps must be in [0, 10000)");
  }
  const keep = 10_000n - savingsBps;
  return (deposit6 * 10_000n + keep - 1n) / keep;
}

/**
 * What a loaded plan was built for. The plan is only good for the settings it
 * was built with: a press must never run a plan made for a previous slider value.
 */
export function planKeyFor(
  pct: number | null,
  savingsPct: number,
  side: "long" | "short" = "long",
): string {
  // The side is part of the key: an add to a losing long is sized differently
  // from a short, so a plan made for one must not run for the other.
  return `${pct ?? "min"}|${clampSavingsPct(savingsPct)}|${side}`;
}

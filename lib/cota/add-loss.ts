// ---------------------------------------------------------------------------
// What an add to a losing position costs in free collateral.
//
// Perpl does not let a position grow while it is under water unless the loss
// is covered too. Reading account 5273 on chain (2026-12-08): a MON long of
// 1,680 at $0.019329, mark $0.007864, $19.26 down, with $20.23 free. Perpl took
// every dollar of it back into the position's collateral to accept a $3.4 add.
// So the size of an add is "free balance, less the loss, less a margin of
// safety", not "free balance".
//
// ONE RULE, TWO READERS. The trade route refuses an add that cannot pay this,
// and the one-click planner sizes the order before the press. They used to
// disagree: the planner sized from free balance alone and offered "Invest
// $19.72" for a trade the route then refused, after the keys were signed.
// Both now call this file, so what the screen offers is what the route allows.
//
// The reserve is the loss plus 10% (funding owed is not on the position frame)
// plus $0.25 for fees. It is deliberately more than the exchange asks for: the
// chain accepted an add that this refuses, and the gap is the buffer.
//
// Pure.
// ---------------------------------------------------------------------------

/** Loss multiplier, in basis points: 11_000 = loss x 1.10. */
export const ADD_LOSS_MULT_BPS = 11_000n;
/** Flat allowance for fees, 6dp ($0.25). */
export const ADD_LOSS_FLAT_6 = 250_000n;

/**
 * Notional an add may be, in USD, or a number <= 0 when free balance cannot
 * collateralize the loss. `lossUsd` is the unrealized price loss on the
 * position being added to.
 */
export function addCapUsd(
  freeUsd: number,
  lossUsd: number,
  leverageX: number,
): number {
  return (freeUsd - lossUsd * 1.1 - 0.25) * leverageX;
}

/** Free collateral an add must leave behind for the loss, 6dp. Rounds up. */
export function addLossReserve6(loss6: bigint): bigint {
  if (loss6 <= 0n) return 0n;
  return (loss6 * ADD_LOSS_MULT_BPS + 9_999n) / 10_000n + ADD_LOSS_FLAT_6;
}

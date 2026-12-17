// ---------------------------------------------------------------------------
// What the Invest panel says about the positions a hunter already holds.
//
// Pure. The panel feeds it the venue's position list, the exchange's own figures
// when they could be read, and the plan it just made, and prints what comes
// back. Nothing here talks to the network.
//
// WHY. On 2026-12-08 a MON long $19.24 down sat under an "Invest $19.72" button
// that could not work, and the only mention of the position was a card below the
// error. The hunter has to know what they hold, and what it does to the next
// press, BEFORE pressing.
//
// OPPOSITE SIDE. Perpl treats an order against an open position as a reduce,
// close or flip, never as a second position. Checked on a fork of account 5273
// (1,680-lot long): OpenShort of 100 lots left 1,580 long; of 1,680 left nothing;
// of 2,500 left an 820-lot short. This app refuses such an order (the trade route
// says "position_open"), so the screen says what Perpl would do and that it is
// not sent from here.
// ---------------------------------------------------------------------------

import type { OneClick } from "./oneclick";
import type { PositionView } from "./venue/position-view";
import type { ChainPosition } from "./venue/position-chain";

export interface PositionCard {
  market: string;
  side: "long" | "short" | "unknown";
  size: number;
  leverageX: number;
  entryUsd: number | null;
  markUsd: number | null;
  /** Unrealized PnL in USD, or null when it cannot be priced. */
  pnlUsd: number | null;
  /** PnL as a share of the collateral the position needed at entry. */
  pnlPct: number | null;
  /** Collateral posted to the position, from the exchange. Null if unread. */
  collateralUsd: number | null;
  /** Collateral plus PnL. Null if unread. */
  equityUsd: number | null;
  /**
   * True when equity is more than the position's whole current value, so the
   * price could fall to zero without liquidating it. Only ever true for a long
   * with exchange figures: anything else needs Perpl's margin rules, which are
   * published in units that contradict each other, so no price is estimated.
   */
  noLiquidation: boolean;
  /** Raw, unscaled venue integers: a market this app does not price. */
  raw: boolean;
}

/**
 * One card per open position. `chain` is the exchange reading for the market
 * this app trades; `markUsd` is the live quote for the same market.
 */
export function buildCards(
  positions: readonly PositionView[],
  tradedMarket: string,
  markUsd: number | null,
  chain: ChainPosition | null,
): PositionCard[] {
  return positions.map((p) => {
    const priced = p.scaled && p.entryUsd !== null;
    const ours = p.market === tradedMarket && p.scaled;
    const useChain = ours && chain !== null;
    const mark = ours ? (chain?.markUsd ?? markUsd) : null;
    const entry = useChain ? chain.entryUsd : p.entryUsd;
    const size = useChain ? chain.lots : p.size;
    const sign = p.side === "long" ? 1 : p.side === "short" ? -1 : 0;

    let pnl: number | null = null;
    if (useChain && sign !== 0) pnl = chain.pnlUsd;
    else if (priced && mark !== null && sign !== 0 && entry !== null)
      pnl = (mark - entry) * size * sign;

    const lev = p.leverageX > 0 ? p.leverageX : 1;
    const atEntry = entry !== null && p.scaled ? (entry * size) / lev : null;
    const pct =
      pnl !== null && atEntry !== null && atEntry > 0
        ? (pnl / atEntry) * 100
        : null;

    const collateral = useChain ? chain.depositUsd : null;
    const equity =
      collateral !== null && pnl !== null ? collateral + pnl : null;
    const noLiq =
      p.side === "long" &&
      equity !== null &&
      mark !== null &&
      equity > size * mark;

    return {
      market: p.market,
      side: p.side,
      size,
      leverageX: p.leverageX,
      entryUsd: entry,
      markUsd: mark,
      pnlUsd: pnl,
      pnlPct: pct,
      collateralUsd: collateral,
      equityUsd: equity,
      noLiquidation: noLiq,
      raw: !p.scaled || p.side === "unknown",
    };
  });
}

/** What the position means for the press on screen. */
export type AddNote =
  | { kind: "none" }
  /** A new order on the held side, and the position is not losing. */
  | { kind: "adds"; side: "long" | "short"; gainUsd: number }
  /** Losing, and the plan can still add `addUsd`. */
  | { kind: "room"; side: "long" | "short"; lossUsd: number; addUsd: number }
  /** Losing, and a new trade cannot fit. `needUsd` more collateral would. */
  | {
      kind: "blocked";
      side: "long" | "short";
      lossUsd: number;
      needUsd: number;
    }
  /** The chosen direction is against the position. */
  | { kind: "opposite"; held: "long" | "short"; chosen: "long" | "short" };

const usd = (a6: bigint) => Number(a6) / 1e6;

export function addNote(args: {
  cards: readonly PositionCard[];
  market: string;
  side: "long" | "short";
  plan: OneClick;
}): AddNote {
  const held = args.cards.find(
    (c) =>
      c.market === args.market && (c.side === "long" || c.side === "short"),
  );
  if (!held || (held.side !== "long" && held.side !== "short"))
    return { kind: "none" };
  if (held.side !== args.side)
    return { kind: "opposite", held: held.side, chosen: args.side };

  const { plan } = args;
  if (!plan.ok && plan.reason === "add_loss" && plan.addLoss) {
    const a = plan.addLoss;
    return {
      kind: "blocked",
      side: held.side,
      lossUsd:
        held.pnlUsd !== null && held.pnlUsd < 0 ? -held.pnlUsd : usd(a.loss6),
      needUsd: a.needFree6 > a.free6 ? usd(a.needFree6 - a.free6) : 0,
    };
  }
  if (plan.ok && plan.addLossReserve6 > 0n) {
    return {
      kind: "room",
      side: held.side,
      lossUsd: held.pnlUsd !== null && held.pnlUsd < 0 ? -held.pnlUsd : 0,
      addUsd: usd(plan.orderNotional6),
    };
  }
  return {
    kind: "adds",
    side: held.side,
    gainUsd: held.pnlUsd !== null && held.pnlUsd > 0 ? held.pnlUsd : 0,
  };
}

// ---------------------------------------------------------------------------
// Size the swap from the route that will run it, not from Perpl's perp price.
//
// On 2026-12-07 the one-click plan priced MON from Perpl's MON perpetual and
// sold 1,547.5461 MON to deposit 12.078927 AUSD. The swap ran on the Uniswap v4
// pool, which paid 11.338875 AUSD for it — 6.1% under the plan, against a 2%
// allowance. Nothing was overspent: the exact MON in the plan left the wallet.
// The plan had simply priced it somewhere the swap does not trade.
//
// So the plan is now sized from the swap's own quote (Uniswap v4 quoter or the
// desk, whichever pays more — chooseRoute), at the size that will actually be
// sold, because price impact depends on size. The pure planner is unchanged: it
// is given the route's effective price instead of the perp's, and the loop here
// runs it again until the price it assumed matches the price the route quotes.
//
// No quote, no plan. A route that cannot be quoted returns a blocked plan; it
// never falls back to the perp price, which is the guess this replaces.
// ---------------------------------------------------------------------------

import { chooseRoute, type AusdRoute, type RouteQuotes } from "./ausd-route";
import {
  planOneClick,
  type Balances,
  type Blocked,
  type Conditions,
  type OneClick,
} from "./oneclick";
import { splitAusd } from "./savings";

/** Slippage on the swap's own minimum, in bps of the route's quote. */
export const SWAP_SLIPPAGE_BPS = 100;

/**
 * Mark-up on the MON sold, in bps: the slippage above plus 50 bps of headroom,
 * so that the quote at the final size, less slippage, still covers the deposit
 * after price impact moves the effective price a hair between iterations.
 */
export const SWAP_SIZING_BPS = BigInt(SWAP_SLIPPAGE_BPS) + 50n;

const MAX_ROUNDS = 5;
/** The price has settled when one more quote moves it by no more than this. */
const SETTLED_BPS = 5;

/** What the hunter is shown before confirming the swap. */
export interface SwapQuote {
  route: AusdRoute;
  /** MON sold, wei. Equal to the plan's swapMonWei. */
  monWei: bigint;
  /** AUSD the route quotes for that MON, 6dp. */
  expectedAusd6: bigint;
  /** The least the swap will accept, 6dp: the quote less SWAP_SLIPPAGE_BPS. */
  minAusd6: bigint;
  /** Share of the swap's AUSD kept in the wallet, bps. */
  savingsBps: bigint;
  /** The expected quote, split: what stays in the wallet and what goes to Perpl. */
  savingsAusd6: bigint;
  perplAusd6: bigint;
  /** The same split at the minimum: the Perpl part is at least this. */
  minPerplAusd6: bigint;
}

export interface RoutedPlan {
  plan: OneClick;
  /** Null when the plan sells no MON. */
  swap: SwapQuote | null;
}

/** The quote less slippage, rounded down. */
export function minAfterSlippage(quote6: bigint, bps = SWAP_SLIPPAGE_BPS) {
  return (quote6 * BigInt(10_000 - bps)) / 10_000n;
}

function noQuote(b: Balances): RoutedPlan {
  const blocked: Blocked = {
    ok: false,
    reason: "no_route_quote",
    shortfallMonWei: 0n,
    haveMonWei: b.walletMonWei,
    needMonWei: 0n,
  };
  return { plan: blocked, swap: null };
}

/** The MON the route will be asked about for this plan, 0 when none. */
function quoteSize(plan: OneClick, c: Conditions): bigint {
  if (plan.ok) return plan.swapMonWei;
  if (plan.reason !== "short") return 0n;
  // Short: no swap would run, but the shortfall is priced off the route too.
  const sell = plan.needMonWei - c.gasReserveWei;
  return sell > 0n ? sell : 0n;
}

export async function planWithRouteQuote(
  b: Balances,
  c: Conditions,
  quote: (monWei: bigint) => Promise<RouteQuotes>,
): Promise<RoutedPlan> {
  // The perp price only SEEDS the first round. It is never what the swap is
  // sized from once a route has answered.
  let price = c.monUsd;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const plan = planOneClick(b, {
      ...c,
      monUsd: price,
      slippageBps: SWAP_SIZING_BPS,
    });
    const monWei = quoteSize(plan, c);
    if (monWei <= 0n) return { plan, swap: null };

    const quotes = await quote(monWei).catch(() => null);
    const q = quotes === null ? null : chooseRoute(quotes);
    if (q === null) return noQuote(b);

    // AUSD per MON the route really pays at this size.
    const next = Number(q.ausdOut) / 1e6 / (Number(monWei) / 1e18);
    if (!(next > 0) || !Number.isFinite(next)) return noQuote(b);
    const settled = (Math.abs(next - price) / price) * 1e4 <= SETTLED_BPS;
    price = next;
    if (!settled) continue;

    if (!plan.ok) return { plan, swap: null };
    const min = minAfterSlippage(q.ausdOut);
    // The Perpl part must be covered even at the minimum the swap will accept,
    // after the savings cut. The wallet's own AUSD never counts toward it.
    const atMin = splitAusd(min, plan.savingsBps);
    if (atMin.deposit6 < plan.depositAusd6) continue;
    const expected = splitAusd(q.ausdOut, plan.savingsBps);
    return {
      plan,
      swap: {
        route: q.route,
        monWei,
        expectedAusd6: q.ausdOut,
        minAusd6: min,
        savingsBps: plan.savingsBps,
        savingsAusd6: expected.savings6,
        perplAusd6: expected.deposit6,
        minPerplAusd6: atMin.deposit6,
      },
    };
  }
  return noQuote(b);
}

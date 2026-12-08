// ---------------------------------------------------------------------------
// One button: get a hunter from "I have some MON" to "I have a position".
//
// The Cota hub grew into eleven buttons — swap, bridge, swap USDC, on-ramp,
// deposit, trade, risk, results, leaderboard, spot, enrol — each of which is a
// real step somebody has to do in roughly that order. A hunter who has just
// walked to a cache and collected 1 MON cannot be expected to work out which
// four of the eleven apply to them, and a tester looking at the trade screen
// wrote "no sé que significa nada". Eleven correct buttons are worse than one.
//
// So this decides, from balances alone, exactly what the next press will do —
// and says so BEFORE it is pressed. Nothing here signs, sends, or spends; it
// returns a plan the screen can print as a sentence and the orchestrator can
// execute. A plan that cannot be carried out comes back as a shortfall with the
// exact number of MON still missing, never as a button that fails on tap.
//
// THE $10 FLOOR IS PERPL'S, NOT OURS. Their published context carries
// min_deposit_amount = min_account_open_amount = 10000000 at six decimals, so
// no deposit under ten dollars is accepted at all. At $0.0341 a MON that is
// ~293 MON, against a spawn worth one. This function is therefore mostly in the
// business of telling a hunter honestly how far away they are, which is the one
// job the eleven buttons did not do.
//
// Pure. No clock, no network, no database. Gas is an ARGUMENT, not a constant:
// deriving a reserve by guessing is a mistake this codebase has already made
// once, and on Monad the whole gas limit is charged whether used or not, so the
// caller estimates it and passes it in.
// ---------------------------------------------------------------------------

import { addLossReserve6 } from "./add-loss";
import { grossForDeposit } from "./savings";

/** What a single press will actually do, in order. */
export type Step = "swap" | "deposit" | "leash" | "trade";

export interface Balances {
  /** Native MON in the hunter's wallet, in wei. */
  walletMonWei: bigint;
  /**
   * AUSD already in the wallet, at 6 decimals. INFORMATION ONLY: the plan never
   * spends it. It is the hunter's savings (see savings.ts), and an Invest buys
   * the AUSD it deposits with MON, every time.
   */
  walletAusd6: bigint;
  /** AUSD already posted at Perpl as collateral, at 6 decimals. */
  perplAusd6: bigint;
}

export interface Conditions {
  /** A trading key is enrolled for this wallet. */
  enrolled: boolean;
  /** A live, unexpired leash governs the market we would trade. */
  hasLeash: boolean;
  /** MON in USD. From the live book, never assumed. */
  monUsd: number;
  /**
   * Perpl's minimum deposit, 6dp. Read from their context rather than written
   * down here: it is their number and they can change it.
   */
  minDeposit6: bigint;
  /** The collateral a trade needs available, 6dp. */
  minTrade6: bigint;
  /**
   * The live leash's notional ceiling, 6dp, or null when none is live yet.
   *
   * The order has to fit UNDER the leash the hunter already signed. Without
   * this the planner would offer a pressable button to someone holding $50
   * against a $20 leash, every step would run, and the last one would bounce
   * off their own ceiling — money moved, no position, and the refusal arriving
   * from the one component whose job is to refuse. When null, the press signs
   * a fresh leash and `oneClickNotional6` is what that leash will permit.
   */
  leashMaxNotional6: bigint | null;
  /**
   * The ceiling a freshly signed one-click leash will carry, 6dp.
   *
   * Used when leashMaxNotional6 is null, so the plan can size an order against
   * the leash it is about to create rather than against one that exists.
   */
  oneClickNotional6: bigint;
  /**
   * The smallest order the venue will actually fill, 6dp.
   *
   * Chain-verified: a $1 MON market order filled 0 and came back
   * TakerOrderSettlementFailed, a $3 one filled fully. An order under this is
   * not a small trade, it is a failed one.
   */
  minFillable6: bigint;
  /**
   * MON held back for gas across every step, in wei.
   *
   * Estimated by the caller against the real calls. A flat reserve is the same
   * bug as a flat gas limit — it is wrong the moment the route or the base fee
   * moves, and on Monad a wrong limit is charged in full anyway.
   */
  gasReserveWei: bigint;
  /** Slippage allowance on the MON->AUSD leg, in basis points. */
  slippageBps: bigint;
  /**
   * MON the hunter has CHOSEN to deploy, in wei, or null for "only what the
   * venue's floor requires".
   *
   * The middle ground between the two things this got wrong in one day. It
   * first deployed the whole wallet, which sold 1,629 MON belonging to someone
   * who had just topped up. Reverting that left it deploying nothing when the
   * account was already funded, so a button saying "put my MON to work" sat
   * next to 1,767 MON and proposed to touch none of it.
   *
   * Neither is a default anyone would choose. An amount the hunter picked is,
   * and it is the only version where the button's promise and its behaviour
   * are the same sentence.
   */
  targetMonWei: bigint | null;
  /**
   * Share of the AUSD the swap delivers that stays in the wallet as savings,
   * in basis points (1000 = 10%). Omitted is 0. The swap is sized so the rest
   * still covers the deposit, even at the swap's minimum. See savings.ts.
   */
  savingsBps?: bigint;
  /**
   * Unrealized price loss, 6dp, on the open position this order would add to
   * (same market, same side). Omitted or zero when there is none or it is in
   * profit.
   *
   * Perpl makes an add collateralize that loss out of FREE balance, so the
   * order cannot be sized from free balance alone. On 2026-12-08 a MON long
   * $19.24 down held $20.23 free and was offered "Invest $19.72"; the trade
   * route refused it, after the leash was signed. See add-loss.ts.
   */
  addLoss6?: bigint;
}

export interface Plan {
  ok: true;
  steps: Step[];
  /** MON to sell for AUSD. Zero when nothing needs funding. */
  swapMonWei: bigint;
  /**
   * AUSD to post to Perpl, guaranteed even if the swap lands at its minimum.
   * Zero when the account is already funded. The order is sized from this.
   */
  depositAusd6: bigint;
  /** AUSD the swap must deliver, savings included. Zero when nothing is sold. */
  buyAusd6: bigint;
  /** Share of the swap's AUSD kept in the wallet, bps. */
  savingsBps: bigint;
  /** Collateral that will back the trade once the steps above have run. */
  tradeAusd6: bigint;
  /**
   * The chosen share was below Perpl's deposit floor and was NOT deployed.
   *
   * The trade still goes ahead on whatever collateral is already at the venue.
   * Reported so the screen can say why the MON did not move, rather than
   * leaving someone to infer it from a figure that did not change.
   */
  chosenTooSmall: boolean;

  /**
   * The notional the order will actually be sent at, 6dp.
   *
   * Clamped to whatever leash governs it, so the press cannot end by having its
   * own order refused by the hunter's own ceiling.
   */
  orderNotional6: bigint;
  /**
   * Collateral held back for the open position's loss, 6dp. Zero when the
   * order adds to nothing that is losing. Kept so the order can be re-sized
   * the same way if the deposit lands short.
   */
  addLossReserve6: bigint;
}

/** Why an add to a losing position cannot be placed, in numbers. */
export interface AddLossBlock {
  /** Collateral that will back the trade once the steps have run, 6dp. */
  free6: bigint;
  /** The position's unrealized loss, 6dp. */
  loss6: bigint;
  /** The biggest add the collateral supports after the loss, 6dp. May be 0. */
  maxAdd6: bigint;
  /** The collateral that WOULD support the smallest fillable add, 6dp. */
  needFree6: bigint;
}

export interface Blocked {
  ok: false;
  reason:
    | "not_enrolled"
    | "short"
    | "below_min_order"
    | "no_route_quote"
    | "add_loss";
  /** Set when reason is "add_loss". */
  addLoss?: AddLossBlock;
  /** Extra MON the wallet still needs. Zero for reasons that are not money. */
  shortfallMonWei: bigint;
  /** What the hunter has to work with now, for a progress line. */
  haveMonWei: bigint;
  /** What they need in total. */
  needMonWei: bigint;
}

export type OneClick = Plan | Blocked;

const WEI = 10n ** 18n;
/** AUSD is 6dp, like USDC. */
const AUSD = 1_000_000n;

/**
 * MON needed to end up with `ausd6` after the swap, in wei.
 *
 * Rounds UP and adds the slippage allowance, because this number decides
 * whether the button is offered at all: landing a hair under Perpl's floor
 * after a swap means the deposit reverts and the hunter has paid gas to end up
 * with AUSD they cannot use. Overshooting costs nothing — the remainder stays
 * theirs as AUSD.
 */
export function monForAusd(
  ausd6: bigint,
  monUsd: number,
  slippageBps: bigint,
): bigint {
  if (!(monUsd > 0) || !Number.isFinite(monUsd)) {
    throw new RangeError("monUsd must be a positive finite price");
  }
  // Price as an integer at 6dp so the division stays in bigint. Ceil both the
  // price conversion and the slippage mark-up.
  const priceE6 = BigInt(Math.ceil(monUsd * 1e6));
  if (priceE6 <= 0n) throw new RangeError("monUsd rounds to zero");
  const withSlip = (ausd6 * (10_000n + slippageBps) + 9_999n) / 10_000n;
  // ausd6 / (priceE6 / 1e6) in wei = ausd6 * 1e18 / priceE6, rounded up.
  return (withSlip * WEI + priceE6 - 1n) / priceE6;
}

/**
 * AUSD a given amount of MON is worth, 6dp, after the slippage allowance.
 *
 * The inverse of monForAusd and rounded the OTHER way — down. That asymmetry is
 * deliberate: monForAusd decides how much to spend and must not come up short,
 * while this one estimates what will arrive and must not promise more than it
 * delivers. Rounding both up would let the plan deposit a figure the swap never
 * produced.
 */
export function ausdForMon(
  monWei: bigint,
  monUsd: number,
  slippageBps: bigint,
): bigint {
  if (!(monUsd > 0) || !Number.isFinite(monUsd)) {
    throw new RangeError("monUsd must be a positive finite price");
  }
  const priceE6 = BigInt(Math.floor(monUsd * 1e6));
  if (priceE6 <= 0n) return 0n;
  const gross = (monWei * priceE6) / WEI;
  return (gross * (10_000n - slippageBps)) / 10_000n;
}

/**
 * The MON that must be SPENDABLE for ausdForMon to yield at least `ausd6`.
 *
 * The exact inverse of ausdForMon, rounded up — and it has to be, because the
 * figure it produces is what a hunter is told to go and earn. monForAusd is NOT
 * interchangeable here: it adds the slippage allowance where ausdForMon
 * subtracts it, so a round trip through the two lands under the target. Using
 * it to report a shortfall would tell someone they needed 295 MON, and when
 * they came back with exactly 295 the button would refuse them again, for a
 * reason no part of the screen could explain.
 */
export function monToYieldAusd(
  ausd6: bigint,
  monUsd: number,
  slippageBps: bigint,
): bigint {
  if (!(monUsd > 0) || !Number.isFinite(monUsd)) {
    throw new RangeError("monUsd must be a positive finite price");
  }
  const priceE6 = BigInt(Math.floor(monUsd * 1e6));
  if (priceE6 <= 0n) throw new RangeError("monUsd rounds to zero");
  const bps = 10_000n - slippageBps;
  if (bps <= 0n) throw new RangeError("slippage cannot be 100% or more");
  // Undo the slippage haircut, then the price, ceiling at every division so the
  // answer is never a wei short of sufficient.
  const gross = (ausd6 * 10_000n + bps - 1n) / bps;
  return (gross * WEI + priceE6 - 1n) / priceE6;
}

/** Collateral an order leaves unused for fee, spread and mark drift. See planOneClick. */
export const ORDER_HEADROOM_BPS = 250n;

/**
 * What one press should do.
 *
 * Order is fixed and each step is skipped only when it is already satisfied:
 * swap for AUSD, post it as collateral, sign the leash that bounds the agent,
 * then trade. The leash is never skipped for convenience — it is the thing that
 * makes every later step bounded, and a button that quietly traded without one
 * would be the product contradicting its own claim.
 */
export function planOneClick(b: Balances, c: Conditions): OneClick {
  const savingsBps = c.savingsBps ?? 0n;
  if (savingsBps < 0n || savingsBps >= 10_000n) {
    throw new RangeError("savingsBps must be in [0, 10000)");
  }
  if (!c.enrolled) {
    return {
      ok: false,
      reason: "not_enrolled",
      shortfallMonWei: 0n,
      haveMonWei: b.walletMonWei,
      needMonWei: 0n,
    };
  }

  const steps: Step[] = [];

  // Already-posted collateral counts first: a hunter who funded last week
  // should not be asked to swap again.
  const haveAtVenue = b.perplAusd6;

  // ONLY WHAT IS NEEDED. NEVER THE WHOLE WALLET.
  //
  // This deployed the entire spendable balance for about eight hours, and in
  // that window someone transferred 1,604 MON in and pressed the button. It
  // sold all of it — 1,629.33 MON, every MON they owned bar the gas — because
  // that is literally what it was written to do. Nothing was lost and nothing
  // malfunctioned; the instruction was wrong.
  //
  // "Put my MON to work" does not mean "sell every MON I own". A control that
  // spends an unbounded balance needs a cap or a confirmation naming the
  // figure, and this had neither. It takes what the venue's floor requires and
  // leaves the rest alone.
  const spendableMonWei =
    b.walletMonWei > c.gasReserveWei ? b.walletMonWei - c.gasReserveWei : 0n;

  // What must reach the venue before a trade is possible at all. Zero when the
  // account is already funded past the trading minimum — in which case nothing
  // is sold at all, which is the common case and now the quiet one.
  const required6 =
    haveAtVenue >= c.minTrade6
      ? 0n
      : c.minTrade6 - haveAtVenue > c.minDeposit6
        ? c.minTrade6 - haveAtVenue
        : c.minDeposit6;

  // What the hunter asked to deploy, in dollars, capped by what they hold.
  const chosenMonWei =
    c.targetMonWei === null
      ? 0n
      : c.targetMonWei > spendableMonWei
        ? spendableMonWei
        : c.targetMonWei;
  // What the chosen MON is worth, less the savings cut: the Perpl part.
  const chosenGross6 = ausdForMon(chosenMonWei, c.monUsd, c.slippageBps);
  const chosen6 = chosenGross6 - (chosenGross6 * savingsBps) / 10_000n;

  // The deposit is the larger of what the venue demands and what was asked
  // for — never more than one, never less than the other. Perpl refuses
  // anything under its floor, so a request below it still costs a floor-sized
  // deposit, and the screen says so before the press.
  const wanted6 = chosen6 > required6 ? chosen6 : required6;

  let depositAusd6 = 0n;
  let buyAusd6 = 0n;
  let swapMonWei = 0n;
  // True when the chosen share was too small to deposit and was dropped rather
  // than rounded up. The screen has to say so; silently doing something ten
  // times larger than was asked for is the whole hazard here.
  let chosenTooSmall = false;

  // AN ASK BELOW PERPL'S FLOOR IS DROPPED, NOT ROUNDED UP.
  //
  // Rounding up is what the code did, and on this wallet it turns "5%" into
  // 84%: five per cent of 353 MON is $0.59, Perpl will not accept a deposit
  // under $10, and max(chosen, floor) therefore sells ~298 MON to satisfy a
  // request for 17.68. Nobody choosing the smallest button means "sell most of
  // what I have", and a control that can do that on a tap has no business
  // doing it quietly.
  //
  // Only safe to drop when the venue can already trade without the deposit —
  // which is exactly when required6 is zero. Where funding IS needed the floor
  // still applies, because there is no smaller deposit to make and refusing
  // outright would strand a hunter who genuinely has to fund.
  if (wanted6 > 0n && wanted6 < c.minDeposit6 && required6 === 0n) {
    chosenTooSmall = true;
  } else if (wanted6 > 0n) {
    depositAusd6 = wanted6 < c.minDeposit6 ? c.minDeposit6 : wanted6;
    // THE WALLET'S OWN AUSD IS NEVER COUNTED. The deposit is bought with MON in
    // full, plus the savings cut on top, so savings can only grow.
    buyAusd6 = grossForDeposit(depositAusd6, savingsBps);

    // Exactly enough to buy the deposit and its savings, not the balance.
    // monForAusd rounds up and carries the slippage allowance, so the swap
    // still clears the floor without reaching for anything else the hunter owns.
    swapMonWei = monForAusd(buyAusd6, c.monUsd, c.slippageBps);
    if (swapMonWei > spendableMonWei) {
      const needMonWei =
        monToYieldAusd(buyAusd6, c.monUsd, c.slippageBps) + c.gasReserveWei;
      return {
        ok: false,
        reason: "short",
        shortfallMonWei:
          needMonWei > b.walletMonWei ? needMonWei - b.walletMonWei : 0n,
        haveMonWei: b.walletMonWei,
        needMonWei,
      };
    }
    steps.push("swap");
    steps.push("deposit");
  }

  // The leash anchors on chain, so signing one costs gas like the other two
  // steps. Only placing the order is free — it goes over the enrolled key.
  const willSignLeash = !c.hasLeash;
  const touchesChain =
    steps.includes("swap") || steps.includes("deposit") || willSignLeash;
  const needMonWei = swapMonWei + (touchesChain ? c.gasReserveWei : 0n);
  if (b.walletMonWei < needMonWei) {
    return {
      ok: false,
      reason: "short",
      shortfallMonWei: needMonWei - b.walletMonWei,
      haveMonWei: b.walletMonWei,
      needMonWei,
    };
  }

  const tradeAusd6 = haveAtVenue + depositAusd6;

  // NEVER THE WHOLE COLLATERAL. Perpl reserves margin for the WORST fill a
  // market order is allowed, not the fill it gets: up to
  // order_max_market_slippage_bps (100 = 1% for MON) above the mark, plus the
  // taker fee. At 1x that margin is the whole notional. Both refused orders on
  // 2026-10-31 (Failed / TakerOrderSettlementFailed, account 5273, $26.002059
  // available, mark ~$0.019394) fit this exactly:
  //
  //   1,344 MON x mark x 1.01 = $26.33  > $26.00   (sized to all of it)
  //   1,328 MON x mark x 1.01 = $26.01  > $26.00   (1% headroom: short a cent)
  //
  // 250 bps = the 1% band + the venue's highest published taker fee (345 per
  // 1e6 at most 0.345%, measured ~9 bps) + room for the mark to move between
  // the quote and the fill. The unused collateral stays the hunter's at Perpl.
  //
  // AND NEVER THE LOSS EITHER. An add to a position that is under water must
  // collateralize the loss out of this same balance first (add-loss.ts), so the
  // loss comes off before the headroom does.
  const addLoss6 = c.addLoss6 ?? 0n;
  const reserve6 = addLossReserve6(addLoss6);
  const afterLoss6 = tradeAusd6 > reserve6 ? tradeAusd6 - reserve6 : 0n;
  const fundable6 = (afterLoss6 * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n;

  // The order sits under whichever leash will govern it: the live one, or the
  // one this press is about to sign. Clamping rather than refusing, because a
  // hunter with more collateral than their ceiling has not done anything wrong
  // — they just cannot put all of it to work under the limits they set.
  const ceiling = c.leashMaxNotional6 ?? c.oneClickNotional6;
  const orderNotional6 = fundable6 < ceiling ? fundable6 : ceiling;

  // The loss, not the leash or the venue's floor, is what leaves too little to
  // trade: the same collateral without it would have filled. Said as its own
  // reason, with the numbers, because the way out is different — more
  // collateral, or fewer MON at risk — and "below the minimum" points at the
  // leash. Checked before the plain minimum so the hunter is told the cause.
  if (reserve6 > 0n && orderNotional6 < c.minFillable6) {
    const noLoss6 = (tradeAusd6 * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n;
    if ((noLoss6 < ceiling ? noLoss6 : ceiling) >= c.minFillable6) {
      // Smallest collateral whose order, after headroom, reaches the floor.
      const floorFund6 =
        (c.minFillable6 * 10_000n + (10_000n - ORDER_HEADROOM_BPS) - 1n) /
        (10_000n - ORDER_HEADROOM_BPS);
      return {
        ok: false,
        reason: "add_loss",
        shortfallMonWei: 0n,
        haveMonWei: b.walletMonWei,
        needMonWei: needMonWei,
        addLoss: {
          free6: tradeAusd6,
          loss6: addLoss6,
          maxAdd6: orderNotional6,
          needFree6: reserve6 + floorFund6,
        },
      };
    }
  }

  // A clamp can land under the venue's fill floor, and an order below it does
  // not fill small — it fails. Better to say so now than after the money has
  // moved through three irreversible steps.
  if (orderNotional6 < c.minFillable6) {
    return {
      ok: false,
      reason: "below_min_order",
      shortfallMonWei: 0n,
      haveMonWei: b.walletMonWei,
      needMonWei: needMonWei,
    };
  }

  if (willSignLeash) steps.push("leash");
  steps.push("trade");

  return {
    ok: true,
    steps,
    swapMonWei,
    depositAusd6,
    buyAusd6,
    savingsBps,
    tradeAusd6,
    orderNotional6,
    chosenTooSmall,
    addLossReserve6: reserve6,
  };
}

/**
 * The order size once the deposit has actually landed.
 *
 * The plan sizes the order from the deposit it expects. A swap can land a few
 * percent under its quote, so the deposit is capped at what the wallet holds
 * (deposit.ts) and arrives short — and an order sized for the full amount is
 * then refused for margin. Taking the shortfall out of the collateral and
 * re-applying the same headroom gives the size Perpl will accept. Never larger
 * than the plan's own figure, so a leash clamp still holds.
 */
export function orderNotionalAfterDeposit(
  plan: Pick<Plan, "depositAusd6" | "tradeAusd6" | "orderNotional6"> &
    Partial<Pick<Plan, "addLossReserve6">>,
  deposited6: bigint,
): bigint {
  if (deposited6 >= plan.depositAusd6) return plan.orderNotional6;
  // The open position's loss comes off first, as in the plan itself.
  const have6 =
    plan.tradeAusd6 -
    (plan.depositAusd6 - deposited6) -
    (plan.addLossReserve6 ?? 0n);
  const fundable6 =
    have6 > 0n ? (have6 * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n : 0n;
  return fundable6 < plan.orderNotional6 ? fundable6 : plan.orderNotional6;
}

/** MON, from wei, for a progress line. Two places is enough to walk toward. */
export function monLabel(wei: bigint): string {
  const whole = wei / WEI;
  const frac = ((wei % WEI) * 100n) / WEI;
  return `${whole}.${frac.toString().padStart(2, "0")}`;
}

/** AUSD, from 6dp, as dollars. */
export function ausdLabel(a6: bigint): string {
  const whole = a6 / AUSD;
  const frac = ((a6 % AUSD) * 100n) / AUSD;
  return `${whole}.${frac.toString().padStart(2, "0")}`;
}

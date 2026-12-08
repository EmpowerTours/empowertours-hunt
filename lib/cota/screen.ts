// Which controls a plan's screen offers. Pure, so it can be tested without a DOM.
import type { OneClick } from "./oneclick";

/**
 * Whether the Savings slider is on screen.
 *
 * Yes on the normal screen, and ALSO on the "not enough yet" screen: the need it
 * shows includes the savings cut, so a wallet that is short at its saved share
 * must be able to lower it from there. Not while finishing a deposit that is
 * already swapped (savings were cut then), and not on screens that are about
 * something else (no key yet, no swap price, order too small).
 */
export function savingsControlVisible(
  plan: OneClick,
  finishingDeposit: boolean,
): boolean {
  if (finishingDeposit) return false;
  if (plan.ok) return true;
  return plan.reason === "short";
}

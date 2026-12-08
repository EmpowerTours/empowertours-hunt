import { describe, expect, it, vi } from "vitest";
import type { RouteQuotes } from "./ausd-route";
import { planOneClick, type Balances, type Conditions } from "./oneclick";
import {
  SWAP_SIZING_BPS,
  minAfterSlippage,
  planWithRouteQuote,
} from "./route-plan";

// 2026-12-07: the plan priced MON from Perpl's perp (about $0.00784) and sold
// 1,547.5461 MON for a 12.08 AUSD deposit. The Uniswap v4 pool paid
// 11.338875 AUSD for exactly that MON ($0.007327 each).
const WEI = 10n ** 18n;
const PERP_PRICE = 0.0078419;

const base: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: PERP_PRICE,
  // A 12.078927 AUSD deposit, as that run planned.
  minDeposit6: 12_078_927n,
  minTrade6: 12_078_927n,
  gasReserveWei: WEI / 10n,
  slippageBps: 200n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
};
const wallet = (over: Partial<Balances> = {}): Balances => ({
  walletMonWei: 3_691n * WEI,
  walletAusd6: 0n,
  perplAusd6: 0n,
  ...over,
});

/** A pool paying ~$0.00735 a MON less price impact that grows with size. */
function pool(spot = 0.00735, depthMon = 200_000) {
  return async (monWei: bigint): Promise<RouteQuotes> => {
    const mon = Number(monWei) / 1e18;
    const out = mon * spot * (1 - mon / depthMon);
    return {
      v4: BigInt(Math.floor(out * 1e6)),
      desk: null,
      deskAvailable: null,
    };
  };
}

describe("planWithRouteQuote", () => {
  it("sizes the swap so the quote, less slippage, still covers the deposit", async () => {
    const r = await planWithRouteQuote(wallet(), base, pool());
    expect(r.plan.ok).toBe(true);
    if (!r.plan.ok || !r.swap) throw new Error("expected a swap");
    expect(r.swap.monWei).toBe(r.plan.swapMonWei);
    expect(r.swap.minAusd6).toBe(minAfterSlippage(r.swap.expectedAusd6));
    expect(r.swap.minAusd6).toBeGreaterThanOrEqual(r.plan.depositAusd6);
    // Not wildly oversized: within 3% of the deposit it is meant to fund.
    expect(Number(r.swap.expectedAusd6)).toBeLessThan(
      Number(r.plan.depositAusd6) * 1.03,
    );
  });

  it("would have come up short priced from the perp, as it did on 2026-12-07", async () => {
    const old = planOneClick(wallet(), { ...base, slippageBps: 200n });
    if (!old.ok) throw new Error("old plan should be ok");
    const q = await pool()(old.swapMonWei);
    // What the old plan expected to land vs what the pool pays at its size.
    expect(Number(q.v4)).toBeLessThan(Number(old.depositAusd6) * 0.99);
    // The routed plan sells more MON to cover the same deposit.
    const r = await planWithRouteQuote(wallet(), base, pool());
    if (!r.plan.ok) throw new Error("expected ok");
    expect(r.plan.swapMonWei).toBeGreaterThan(old.swapMonWei);
  });

  it("accounts for AUSD already in the wallet: only the remainder is bought", async () => {
    const full = await planWithRouteQuote(wallet(), base, pool());
    const part = await planWithRouteQuote(
      wallet({ walletAusd6: 11_519_903n }),
      base,
      pool(),
    );
    if (!full.plan.ok || !part.plan.ok || !part.swap) throw new Error("ok");
    expect(part.plan.swapMonWei).toBeLessThan(full.plan.swapMonWei / 10n);
    expect(part.swap.minAusd6).toBeGreaterThanOrEqual(
      part.plan.depositAusd6 - 11_519_903n,
    );
  });

  it("sells nothing and asks for no quote when the wallet already holds enough AUSD", async () => {
    const quote = vi.fn(pool());
    const r = await planWithRouteQuote(
      wallet({ walletAusd6: 20_000_000n }),
      base,
      quote,
    );
    expect(r.swap).toBeNull();
    expect(quote).not.toHaveBeenCalled();
  });

  it("uses the desk when it pays more", async () => {
    const q = async (monWei: bigint): Promise<RouteQuotes> => {
      const v4 = await pool(0.007)(monWei);
      const d = await pool(0.0074)(monWei);
      return { v4: v4.v4, desk: d.v4, deskAvailable: 1_000_000_000n };
    };
    const r = await planWithRouteQuote(wallet(), base, q);
    expect(r.swap?.route).toBe("desk");
  });

  it("fails safe when no route can be quoted: blocked, no swap", async () => {
    const none = async (): Promise<RouteQuotes> => ({
      v4: null,
      desk: null,
      deskAvailable: null,
    });
    const r = await planWithRouteQuote(wallet(), base, none);
    expect(r.plan.ok).toBe(false);
    if (!r.plan.ok) expect(r.plan.reason).toBe("no_route_quote");
    expect(r.swap).toBeNull();
  });

  it("fails safe when the quote call throws", async () => {
    const boom = async (): Promise<RouteQuotes> => {
      throw new Error("rpc down");
    };
    const r = await planWithRouteQuote(wallet(), base, boom);
    if (r.plan.ok) throw new Error("must not plan on a guessed price");
    expect(r.plan.reason).toBe("no_route_quote");
  });

  it("settles in a few quotes", async () => {
    const quote = vi.fn(pool());
    await planWithRouteQuote(wallet(), base, quote);
    expect(quote.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("says short, priced from the route, when the wallet cannot afford the swap", async () => {
    const r = await planWithRouteQuote(
      wallet({ walletMonWei: 500n * WEI }),
      base,
      pool(),
    );
    if (r.plan.ok) throw new Error("expected short");
    expect(r.plan.reason).toBe("short");
    // Priced at the pool's lower price, the need is bigger than the perp's.
    const perp = planOneClick(wallet({ walletMonWei: 500n * WEI }), {
      ...base,
      slippageBps: 200n,
    });
    if (perp.ok) throw new Error("perp plan should be short too");
    expect(r.plan.needMonWei).toBeGreaterThan(perp.needMonWei);
  });

  it("exports a sizing mark-up above the slippage it enforces", () => {
    expect(SWAP_SIZING_BPS).toBeGreaterThan(100n);
  });
});

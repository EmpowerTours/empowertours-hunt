// ---------------------------------------------------------------------------
// MON -> AUSD: pick between the Uniswap v4 pool and our desk, and run it.
//
// The one place /cota/swap and the one-click run decide this, so the two can
// never disagree about which route a hunter's MON took.
//
// The rule is the hunter's: whichever pays more AUSD for the same MON. Ties go
// to v4, because a desk fill spends AUSD we have to replace by hand. The desk
// is only a candidate while its float covers the quote.
//
// Its per-address cap cannot be read ahead — there is no getter we use — but
// it surfaces in the desk's simulation, before anything is sent. So a desk
// attempt that fails WITHOUT sending falls back to v4 (when v4 had a quote);
// one that failed after sending is reported, never retried.
// ---------------------------------------------------------------------------

import type { Address, Hex, LocalAccount } from "viem";
import {
  SWAP_ABI,
  SWAP_ADDRESS,
  minOut,
  publicClient,
  swapMonToAusdViaDesk,
} from "./swap";
import { quoteMonToAusdV4, swapMonToAusdViaV4 } from "./uniswap-v4";

export type AusdRoute = "v4" | "desk";

export interface RouteQuotes {
  v4: bigint | null;
  desk: bigint | null;
  /** AUSD the desk can still pay out. */
  deskAvailable: bigint | null;
}

/** The better route for these quotes, or null when neither can fill. */
export function chooseRoute(
  q: RouteQuotes,
): { route: AusdRoute; ausdOut: bigint } | null {
  const v4 = q.v4 !== null && q.v4 > 0n ? q.v4 : null;
  const deskFits =
    q.desk !== null &&
    q.desk > 0n &&
    (q.deskAvailable === null || q.desk <= q.deskAvailable);
  const desk = deskFits ? q.desk : null;
  if (v4 === null && desk === null) return null;
  if (desk === null || (v4 !== null && v4 >= desk)) {
    return { route: "v4", ausdOut: v4 as bigint };
  }
  return { route: "desk", ausdOut: desk };
}

/** Both quotes, each null if its read failed. Read-only. */
export async function quoteAusdRoutes(monWei: bigint): Promise<RouteQuotes> {
  const pc = publicClient();
  const [v4, desk, deskAvailable] = await Promise.all([
    quoteMonToAusdV4(monWei).catch(() => null),
    (
      pc.readContract({
        address: SWAP_ADDRESS,
        abi: SWAP_ABI,
        functionName: "quote",
        args: [monWei],
      }) as Promise<bigint>
    ).catch(() => null),
    (
      pc.readContract({
        address: SWAP_ADDRESS,
        abi: SWAP_ABI,
        functionName: "available",
      }) as Promise<bigint>
    ).catch(() => null),
  ]);
  return { v4, desk, deskAvailable };
}

/**
 * Quotes for the routes THIS wallet can actually run.
 *
 * The desk's quote is public but its acceptance is per wallet: on 2026-12-07
 * the desk quoted more than the pool, then refused the wallet with "address
 * cap", and the swap ran on the pool for less. A price the hunter cannot get is
 * not a quote, so when the desk would win it is simulated from this wallet
 * first (a free eth_call) and dropped if it refuses.
 */
export async function quoteExecutableRoutes(
  owner: Address,
  monWei: bigint,
): Promise<RouteQuotes> {
  const q = await quoteAusdRoutes(monWei);
  if (q.desk === null || q.desk <= 0n) return q;
  if (q.v4 !== null && q.v4 >= q.desk) return q; // the desk would not be picked
  try {
    await publicClient().simulateContract({
      account: owner,
      address: SWAP_ADDRESS,
      abi: SWAP_ABI,
      functionName: "swap",
      args: [minOut(q.desk)],
      value: monWei,
    });
    return q;
  } catch {
    return { ...q, desk: null };
  }
}

export interface AusdSwapResult {
  route: AusdRoute;
  hash: Hex;
  ausdOut: bigint;
}

/** Injected so the choose-and-fall-back sequencing is testable without a chain. */
export interface AusdRunners {
  quote: (monWei: bigint) => Promise<RouteQuotes>;
  v4: (onSent: (h: Hex) => void) => Promise<{ hash: Hex; ausdOut: bigint }>;
  desk: (onSent: (h: Hex) => void) => Promise<{ hash: Hex; ausdOut: bigint }>;
}

/**
 * The best route's quote came in under the minimum the hunter was shown.
 * Thrown before anything is signed, so nothing has moved.
 */
export class SwapBelowMinimum extends Error {
  readonly nothingSent = true;
  constructor(
    readonly quoted: bigint,
    readonly minimum: bigint,
  ) {
    super(
      `The swap price moved: it would now pay ${quoted} (6dp) AUSD, under the ${minimum} minimum you were shown. Nothing was sent.`,
    );
    this.name = "SwapBelowMinimum";
  }
}

export interface SwapOptions {
  /** Slippage for the on-chain minimum, in bps of the route's own quote. */
  slippageBps?: number;
  /**
   * The least AUSD (6dp) the hunter was shown before confirming. The swap
   * refuses to run when the live quote is under it, and the v4 transaction's
   * own minimum is never set below it.
   */
  minAusdOut?: bigint;
}

export async function runAusdSwap(
  monWei: bigint,
  r: AusdRunners,
  onSent?: (route: AusdRoute, h: Hex) => void,
  opts?: Pick<SwapOptions, "minAusdOut">,
): Promise<AusdSwapResult> {
  const choice = chooseRoute(await r.quote(monWei));
  if (choice === null) {
    throw new Error(
      "Neither the Uniswap pool nor the desk can fill this right now.",
    );
  }
  if (opts?.minAusdOut && choice.ausdOut < opts.minAusdOut) {
    throw new SwapBelowMinimum(choice.ausdOut, opts.minAusdOut);
  }
  const attempt = async (route: AusdRoute) => {
    let sent = false;
    try {
      const out = await r[route]((h) => {
        sent = true;
        onSent?.(route, h);
      });
      return { route, ...out };
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), {
        sent,
      });
    }
  };
  if (choice.route === "v4") return attempt("v4");
  try {
    return await attempt("desk");
  } catch (e) {
    // Only a desk failure that sent nothing — its cap, a stale price — may
    // fall back. A sent-and-reverted desk swap already cost gas; say so.
    const quotes = await r.quote(monWei);
    if (
      (e as { sent?: boolean }).sent ||
      quotes.v4 === null ||
      quotes.v4 <= 0n
    ) {
      throw e;
    }
    // The pool pays less than the desk did; say so before signing if that is
    // now under the minimum the hunter was shown.
    if (opts?.minAusdOut && quotes.v4 < opts.minAusdOut) {
      throw new SwapBelowMinimum(quotes.v4, opts.minAusdOut);
    }
    return attempt("v4");
  }
}

/** The real thing: v4 pool or desk, signed by the hunter's wallet. */
export function swapMonToAusd(
  account: LocalAccount,
  monWei: bigint,
  onSent?: (route: AusdRoute, h: Hex) => void,
  opts?: SwapOptions,
): Promise<AusdSwapResult> {
  return runAusdSwap(
    monWei,
    {
      quote: (m) => quoteExecutableRoutes(account.address, m),
      v4: (s) =>
        swapMonToAusdViaV4({
          account,
          monWei,
          onSent: s,
          slippageBps: opts?.slippageBps,
          floorAusd: opts?.minAusdOut,
        }),
      desk: (s) => swapMonToAusdViaDesk(account, monWei, s),
    },
    onSent,
    opts,
  );
}

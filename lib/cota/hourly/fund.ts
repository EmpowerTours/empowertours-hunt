// Funding a Hyperliquid trading account from another chain, through NEAR
// Intents 1Click. The player sends USDC to a one-time deposit address and it
// arrives as USDC in the perps balance of their own Hyperliquid account, which
// has the same address as their passkey wallet. Cota never holds it.
//
// Proven live 2026-12-17: 6 USDC from Ethereum arrived as 5.68 in about four
// minutes. The flat fee was about 0.32 USDC.

export const ONECLICK_URL = "https://1click.chaindefuser.com/v0";

/** Hyperliquid USDC, credited to the perps balance. */
export const HYPERLIQUID_USDC =
  "1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054";

/** Chains a player can send USDC from. EVM only, so a refund can go back to the same address. */
export const ORIGINS = {
  base: {
    label: "Base",
    asset: "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
  },
  arbitrum: {
    label: "Arbitrum",
    asset: "nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near",
  },
  ethereum: {
    label: "Ethereum",
    asset: "nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near",
  },
  monad: {
    label: "Monad",
    asset: "nep245:v2_1.omni.hot.tg:143_2dmLwYWkCQKyTjeUPAsGJuiVLbFx",
  },
} as const;

export type Origin = keyof typeof ORIGINS;
export const isOrigin = (x: unknown): x is Origin =>
  typeof x === "string" && Object.hasOwn(ORIGINS, x);

export const MIN_FUND_USDC = 12;
export const MAX_FUND_USDC = 500;
const USDC_DECIMALS = 6;
/** How long the one-time address stays good. */
const ADDRESS_LIFE_MS = 2 * 3_600_000;

export class FundError extends Error {}

/** The 1Click request for `amountUsdc` from `origin` into `wallet`'s Hyperliquid account. */
export function quoteRequest(
  origin: Origin,
  amountUsdc: number,
  wallet: string,
  nowMs: number,
) {
  if (
    !Number.isFinite(amountUsdc) ||
    amountUsdc < MIN_FUND_USDC ||
    amountUsdc > MAX_FUND_USDC
  )
    throw new FundError(
      `amount must be between ${MIN_FUND_USDC} and ${MAX_FUND_USDC} USDC`,
    );
  return {
    dry: false,
    depositMode: "SIMPLE",
    swapType: "EXACT_INPUT",
    slippageTolerance: 100,
    originAsset: ORIGINS[origin].asset,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: HYPERLIQUID_USDC,
    amount: String(Math.round(amountUsdc * 10 ** USDC_DECIMALS)),
    // A failed deposit goes back to the same address on the chain it came from.
    refundTo: wallet,
    refundType: "ORIGIN_CHAIN",
    recipient: wallet,
    recipientType: "DESTINATION_CHAIN",
    deadline: new Date(nowMs + ADDRESS_LIFE_MS).toISOString(),
  } as const;
}

export interface FundQuote {
  depositAddress: string;
  origin: Origin;
  sendUsdc: number;
  arrivesUsdc: number;
  feeUsdc: number;
  waitSeconds: number;
  deadline: string;
}

/** What the player is shown, read from a 1Click answer. Throws if it is not usable. */
export function readQuote(origin: Origin, answer: unknown): FundQuote {
  const q = (answer as { quote?: Record<string, unknown> } | null)?.quote;
  const address = q?.depositAddress;
  const sendUsdc = Number(q?.amountInFormatted);
  const arrivesUsdc = Number(q?.amountOutFormatted);
  if (
    typeof address !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(address) ||
    !(sendUsdc > 0) ||
    !(arrivesUsdc > 0) ||
    arrivesUsdc > sendUsdc
  )
    throw new FundError("the bridge did not return a usable deposit address");
  return {
    depositAddress: address,
    origin,
    sendUsdc,
    arrivesUsdc,
    feeUsdc: Math.round((sendUsdc - arrivesUsdc) * 100) / 100,
    waitSeconds: Number(q?.timeEstimate) || 0,
    deadline: String(q?.deadline ?? ""),
  };
}

export async function fetchQuote(
  origin: Origin,
  amountUsdc: number,
  wallet: string,
): Promise<FundQuote> {
  const res = await fetch(`${ONECLICK_URL}/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(quoteRequest(origin, amountUsdc, wallet, Date.now())),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok)
    throw new FundError("the bridge refused that amount; try another");
  return readQuote(origin, await res.json());
}

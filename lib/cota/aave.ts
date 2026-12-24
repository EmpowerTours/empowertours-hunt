// Saving AUSD or USDC on Aave v3 (Monad), from the hunter's own wallet.
//
// The hunter approves the token to Aave's Pool and supplies it; Aave credits an
// interest-bearing balance (the aToken) to the same wallet. Taking it out is
// one call. Cota never holds the money and has no contract of its own in the
// path: every transaction is signed by the hunter's passkey and goes straight
// to Aave.
//
// Addresses are from Aave's address book (AaveV3Monad) and were read back from
// the chain on 2026-12-21: PoolAddressesProvider.getPool() returns POOL, and
// the data provider's getReserveTokensAddresses() returns each aToken below.
// That day AUSD paid 1.48% a year and USDC 4.17%; the rate is Aave's, moves
// with borrowing, and is read live.

import { type Hex, type LocalAccount, maxUint256 } from "viem";
import { revertName } from "@/lib/cota/deposit";
import { publicClient, walletClientFor } from "@/lib/cota/swap";

export const AAVE_POOL = "0x69a5F9AD4f96ebf0a0C792dD42a01cC5C0102fef" as const;
export const AAVE_DATA_PROVIDER =
  "0xB65A68B98274ef7D9a60E0C0747dD1BEc3D32fad" as const;

/** What can be saved. Both are 6-decimal dollar tokens. */
export const SAVE_ASSETS = {
  AUSD: {
    token: "0x00000000eFE302BEAA2b3e6e1b18d08D69a9012a",
    aToken: "0xdeBFeDF35faEd5d1664E553545e144C02227A2Ec",
  },
  USDC: {
    token: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
    aToken: "0x35a73BAcb179d3740395A3ceCc87FF2e581d6042",
  },
} as const;

export type SaveAsset = keyof typeof SAVE_ASSETS;
export const SAVE_DECIMALS = 6;
export const isSaveAsset = (x: unknown): x is SaveAsset =>
  typeof x === "string" && Object.hasOwn(SAVE_ASSETS, x);

const RAY = 10n ** 27n;

/** Aave's yearly deposit rate (a ray) as a percentage, e.g. 1.48. */
export function ratePercent(rateRay: bigint): number {
  return Number((rateRay * 1_000_000n) / RAY) / 10_000;
}

/** What `amount` earns in a year at `rateRay`, in the token's own units. */
export function yearlyEarnings(amount: bigint, rateRay: bigint): bigint {
  return (amount * rateRay) / RAY;
}

/** 6-decimal units as a plain number string with `places` decimals, rounded down. */
export function formatSaved(amount: bigint, places = 2): string {
  const unit = 10n ** BigInt(SAVE_DECIMALS);
  const whole = amount / unit;
  if (places === 0) return whole.toString();
  const frac = (amount % unit)
    .toString()
    .padStart(SAVE_DECIMALS, "0")
    .slice(0, places);
  return `${whole}.${frac}`;
}

/**
 * For the headline only: nearest cent, so a deposit of 5 that Aave records as
 * 4.999999 reads "5.00". Amounts that get sent still use the exact figure.
 */
export function formatSavedNearest(amount: bigint): string {
  const half = 10n ** BigInt(SAVE_DECIMALS - 2) / 2n;
  return formatSaved(amount + half);
}

const ERC20_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const AAVE_POOL_ABI = [
  {
    name: "supply",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referralCode", type: "uint16" },
    ],
    outputs: [],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const DATA_PROVIDER_ABI = [
  {
    name: "getReserveData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "unbacked", type: "uint256" },
      { name: "accruedToTreasuryScaled", type: "uint256" },
      { name: "totalAToken", type: "uint256" },
      { name: "totalStableDebt", type: "uint256" },
      { name: "totalVariableDebt", type: "uint256" },
      { name: "liquidityRate", type: "uint256" },
      { name: "variableBorrowRate", type: "uint256" },
      { name: "stableBorrowRate", type: "uint256" },
      { name: "averageStableBorrowRate", type: "uint256" },
      { name: "liquidityIndex", type: "uint256" },
      { name: "variableBorrowIndex", type: "uint256" },
      { name: "lastUpdateTimestamp", type: "uint40" },
    ],
  },
  {
    name: "getReserveConfigurationData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "decimals", type: "uint256" },
      { name: "ltv", type: "uint256" },
      { name: "liquidationThreshold", type: "uint256" },
      { name: "liquidationBonus", type: "uint256" },
      { name: "reserveFactor", type: "uint256" },
      { name: "usageAsCollateralEnabled", type: "bool" },
      { name: "borrowingEnabled", type: "bool" },
      { name: "stableBorrowRateEnabled", type: "bool" },
      { name: "isActive", type: "bool" },
      { name: "isFrozen", type: "bool" },
    ],
  },
  {
    name: "getPaused",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "isPaused", type: "bool" }],
  },
] as const;

/** The few client methods used here; a test passes fakes or a fork. */
export interface SaveClients {
  pub: {
    readContract: (a: never) => Promise<unknown>;
    simulateContract: (a: never) => Promise<unknown>;
    waitForTransactionReceipt: (a: {
      hash: Hex;
    }) => Promise<{ status: string }>;
  };
  wallet: { writeContract: (a: never) => Promise<Hex> };
}

const liveClients = (account: LocalAccount): SaveClients => ({
  pub: publicClient() as unknown as SaveClients["pub"],
  wallet: walletClientFor(account) as unknown as SaveClients["wallet"],
});

export interface Savings {
  /** The token sitting in the wallet, not saved. */
  wallet: bigint;
  /** Saved on Aave, interest included. */
  saved: bigint;
  /** Aave's yearly deposit rate, a ray. */
  rateRay: bigint;
  /** Whether Aave takes new deposits of this token right now. */
  open: boolean;
  /** Whether Aave lets this token be taken out right now. */
  canTakeOut: boolean;
}

/** One wallet's position in one token, plus the market's rate and state. */
export async function readSavings(
  asset: SaveAsset,
  owner: `0x${string}`,
  pub: SaveClients["pub"] = publicClient() as unknown as SaveClients["pub"],
): Promise<Savings> {
  const { token, aToken } = SAVE_ASSETS[asset];
  const balance = (address: `0x${string}`) =>
    pub.readContract({
      address,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [owner],
    } as never) as Promise<bigint>;
  const provider = (functionName: string) =>
    pub.readContract({
      address: AAVE_DATA_PROVIDER,
      abi: DATA_PROVIDER_ABI,
      functionName,
      args: [token],
    } as never);
  const [wallet, saved, data, config, paused] = await Promise.all([
    balance(token),
    balance(aToken),
    provider("getReserveData") as Promise<readonly bigint[]>,
    provider("getReserveConfigurationData") as Promise<readonly unknown[]>,
    provider("getPaused") as Promise<boolean>,
  ]);
  const active = config[8] === true;
  const frozen = config[9] !== false;
  const notPaused = paused === false;
  return {
    wallet,
    saved,
    rateRay: data[5],
    open: active && !frozen && notPaused,
    // A frozen market still lets money out; an inactive or paused one does not.
    canTakeOut: active && notPaused,
  };
}

/** Thrown before anything is sent, so nothing has moved. */
export class SaveNotSent extends Error {
  readonly nothingSent = true;
  constructor(
    message: string,
    readonly code: "nothing_to_save" | "nothing_saved" | "closed",
  ) {
    super(message);
    this.name = "SaveNotSent";
  }
}

export interface SaveResult {
  approveTx: Hex | null;
  txHash: Hex;
  /** What was actually saved. Less than asked when the wallet held less. */
  amount: bigint;
}

/**
 * Approve `asset` to Aave's Pool, then supply it for the wallet itself.
 *
 * The amount is capped at what the wallet holds. The approval is for exactly
 * that amount, never unlimited. Only a supply that simulates cleanly is sent.
 */
export async function save(
  account: LocalAccount,
  asset: SaveAsset,
  requested: bigint,
  clients: SaveClients = liveClients(account),
): Promise<SaveResult> {
  const { pub, wallet } = clients;
  const { token } = SAVE_ASSETS[asset];
  const now = await readSavings(asset, account.address, pub);
  if (!now.open)
    throw new SaveNotSent(
      `Aave is not taking ${asset} deposits right now.`,
      "closed",
    );
  const amount = requested < now.wallet ? requested : now.wallet;
  if (!(amount > 0n))
    throw new SaveNotSent(
      `No ${asset} in the wallet to save.`,
      "nothing_to_save",
    );

  const allowance = (await pub.readContract({
    address: token,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, AAVE_POOL],
  } as never)) as bigint;
  let approveTx: Hex | null = null;
  if (allowance < amount) {
    approveTx = await wallet.writeContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [AAVE_POOL, amount],
    } as never);
    const r = await pub.waitForTransactionReceipt({ hash: approveTx });
    if (r.status !== "success") throw new Error(`${asset} approval failed`);
  }

  const call = {
    address: AAVE_POOL,
    abi: AAVE_POOL_ABI,
    functionName: "supply",
    args: [token, amount, account.address, 0],
  };
  await pub.simulateContract({ account: account.address, ...call } as never);
  const txHash = await wallet.writeContract(call as never);
  const r = await pub.waitForTransactionReceipt({ hash: txHash });
  if (r.status !== "success") throw new Error("supply reverted");
  return { approveTx, txHash, amount };
}

export interface TakeOutResult {
  txHash: Hex;
  /** True when everything saved was taken out, interest to the last unit. */
  all: boolean;
}

/**
 * Take `requested` of `asset` out of Aave, back to the same wallet.
 *
 * Asking for everything (or more) sends Aave's own "all of it" amount, so
 * interest earned between this read and the transaction comes out too and no
 * dust is left behind.
 */
export async function takeOut(
  account: LocalAccount,
  asset: SaveAsset,
  requested: bigint,
  clients: SaveClients = liveClients(account),
): Promise<TakeOutResult> {
  const { pub, wallet } = clients;
  const { token } = SAVE_ASSETS[asset];
  const now = await readSavings(asset, account.address, pub);
  if (!(now.saved > 0n))
    throw new SaveNotSent(`No ${asset} saved on Aave.`, "nothing_saved");
  if (!now.canTakeOut)
    throw new SaveNotSent(
      `Aave has paused ${asset}; it cannot be taken out right now.`,
      "closed",
    );
  if (!(requested > 0n))
    throw new SaveNotSent("Enter an amount to take out.", "nothing_saved");
  const all = requested >= now.saved;
  const call = {
    address: AAVE_POOL,
    abi: AAVE_POOL_ABI,
    functionName: "withdraw",
    args: [token, all ? maxUint256 : requested, account.address],
  };
  await pub.simulateContract({ account: account.address, ...call } as never);
  const txHash = await wallet.writeContract(call as never);
  const r = await pub.waitForTransactionReceipt({ hash: txHash });
  if (r.status !== "success") throw new Error("withdraw reverted");
  return { txHash, all };
}

export function explainSaveError(err: unknown, lang: "es" | "en"): string {
  const es = lang === "es";
  if (err instanceof SaveNotSent) {
    if (err.code === "nothing_to_save")
      return es
        ? "No tienes de esa moneda en tu cartera. No se envió nada."
        : "None of that token in your wallet. Nothing was sent.";
    if (err.code === "nothing_saved")
      return es
        ? "No tienes nada guardado ahí. No se envió nada."
        : "Nothing saved there. Nothing was sent.";
    return es
      ? "Aave no lo permite en este momento. No se envió nada."
      : "Aave does not allow that right now. Nothing was sent.";
  }
  const text = err instanceof Error ? err.message.toLowerCase() : "";
  if (text.includes("insufficient funds") || text.includes("gas"))
    return es
      ? "Falta MON para el gas. Deja unos 0.05 MON en tu cartera."
      : "Not enough MON for gas. Keep about 0.05 MON in your wallet.";
  if (revertName(err) !== null || text.includes("revert"))
    return es
      ? "Aave rechazó la operación. Tu dinero no se movió."
      : "Aave refused the transaction. Your money did not move.";
  return es
    ? "No se pudo completar. Revisa tu saldo e intenta de nuevo."
    : "That did not go through. Check your balance and try again.";
}

// ---------------------------------------------------------------------------
// "Earned so far" needs to know what went in. Aave only reports the balance, so
// the net amount put in is kept on this device, per wallet and token. It is a
// convenience: on another phone the row is simply not shown.

export interface SaveLedger {
  /** Put in minus taken out, never below zero. */
  net: string;
  /** When the first deposit this ledger knows of was made (ms). */
  since: number;
}

export const ledgerKey = (wallet: string, asset: SaveAsset) =>
  `cota.save.v1:${wallet.toLowerCase()}:${asset}`;

/** The ledger after `delta` goes in (positive) or comes out (negative). */
export function nextLedger(
  prev: SaveLedger | null,
  delta: bigint,
  emptied = false,
  nowMs: number = Date.now(),
): SaveLedger | null {
  if (emptied) return null;
  const net = (prev ? BigInt(prev.net) : 0n) + delta;
  if (!(net > 0n)) return null;
  return { net: net.toString(), since: prev?.since ?? nowMs };
}

/** Interest earned, or null when it cannot be told from this device. */
export function earned(
  saved: bigint,
  ledger: SaveLedger | null,
): bigint | null {
  if (!ledger) return null;
  const net = BigInt(ledger.net);
  return saved >= net ? saved - net : null;
}

// Fund a Perpl account with AUSD collateral — the step that was missing between
// the MON→AUSD swap and enrolling a trading key.
//
// A hunter cannot enroll a Perpl key (let alone trade) until an on-chain account
// EXISTS. Perpl separates the two: `createAccount(amountCNS)` opens the account
// with initial collateral, `depositCollateral(amount)` tops up an existing one.
// The enrollment "venue refused (404 profile not found)" a hunter hits is simply
// that this step never ran. This is that step.
//
// On-chain, from the hunter's OWN Mera wallet (the account holder): approve AUSD
// to the exchange, then create-or-top-up. Same shape as the MON→AUSD swap.
// Everything here is chain-verified (2026-09-08): the exchange, the AUSD token,
// the two selectors, and the 10-AUSD minimum all read off Perpl's own config and
// bytecode.

import {
  BaseError,
  ContractFunctionRevertedError,
  type Hex,
  type LocalAccount,
} from "viem";
import { AUSD_DECIMALS, publicClient, walletClientFor } from "@/lib/cota/swap";

/** Perpl exchange (proxy → impl 0xf7df18…). Holds all AUSD collateral. */
export const PERPL_EXCHANGE_ADDRESS =
  "0x34b6552d57a35a1d042ccae1951bd1c370112a6f" as const;

/** AUSD collateral token on Monad, 6 decimals. */
export const AUSD_ADDRESS =
  "0x00000000efe302beaa2b3e6e1b18d08d69a9012a" as const;

/**
 * Perpl's own minimum to open an account / deposit — 10 AUSD.
 * From /v1/pub/context: min_account_open_amount = min_deposit_amount =
 * 10_000_000 (AUSD, 6dp).
 */
export const MIN_DEPOSIT_6DP = 10_000_000n;

/**
 * OpenZeppelin v5 ERC-20 errors. The exchange pulls AUSD with transferFrom, so
 * a short balance or allowance reverts INSIDE the exchange with the token's
 * error (0xe450d38c ERC20InsufficientBalance). viem decodes against the ABI of
 * the contract it called, so these have to be in PERPL_ABI too — otherwise the
 * hunter sees "unable to decode signature".
 */
const ERC20_ERRORS = [
  {
    name: "ERC20InsufficientBalance",
    type: "error",
    inputs: [
      { name: "sender", type: "address" },
      { name: "balance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
  },
  {
    name: "ERC20InsufficientAllowance",
    type: "error",
    inputs: [
      { name: "spender", type: "address" },
      { name: "allowance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
  },
] as const;

export const AUSD_ABI = [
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
  ...ERC20_ERRORS,
] as const;

export const PERPL_ABI = [
  {
    name: "createAccount",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "amountCNS", type: "uint256" }],
    outputs: [{ name: "accountId", type: "uint256" }],
  },
  {
    name: "depositCollateral",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
  {
    name: "withdrawCollateral",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
  ...ERC20_ERRORS,
  // Reverts AccountDoesNotExist(address) when the wallet has no account.
  {
    name: "getAccountByAddr",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "accountAddress", type: "address" }],
    outputs: [
      {
        name: "accountInfo",
        type: "tuple",
        components: [
          { name: "accountId", type: "uint256" },
          { name: "balanceCNS", type: "uint256" },
          { name: "lockedBalanceCNS", type: "uint256" },
          { name: "frozen", type: "uint8" },
          { name: "accountAddr", type: "address" },
          {
            name: "positions",
            type: "tuple",
            components: [
              { name: "bank1", type: "uint256" },
              { name: "bank2", type: "uint256" },
              { name: "bank3", type: "uint256" },
              { name: "bank4", type: "uint256" },
            ],
          },
        ],
      },
    ],
  },
  // Custom errors the deposit path can hit. Signatures and selectors are from
  // Perpl's own SDK (docs.rs/perpl-sdk, abi::errors::Exchange). Listing them
  // here is what lets viem name a revert instead of printing a raw selector:
  // 0x646095e8 was AccountExists, and nobody could tell.
  {
    name: "AccountExists",
    type: "error",
    inputs: [
      { name: "accountAddress", type: "address" },
      { name: "accountId", type: "uint256" },
    ],
  },
  {
    name: "AccountDoesNotExist",
    type: "error",
    inputs: [{ name: "accountAddress", type: "address" }],
  },
  {
    name: "AccountFrozen",
    type: "error",
    inputs: [{ name: "status", type: "uint8" }],
  },
  {
    name: "AddressBlocked",
    type: "error",
    inputs: [{ name: "accountAddress", type: "address" }],
  },
  { name: "ExchangeHalted", type: "error", inputs: [] },
  {
    name: "InsufficientFunds",
    type: "error",
    inputs: [
      { name: "available", type: "uint256" },
      { name: "required", type: "uint256" },
    ],
  },
  {
    name: "DepositExceedsCNS64",
    type: "error",
    inputs: [
      { name: "a", type: "uint256" },
      { name: "b", type: "uint256" },
      { name: "max", type: "uint80" },
    ],
  },
] as const;

/** Human AUSD string → 6dp integer, or null if malformed / too precise. */
export function parseAusd(input: string): bigint | null {
  const m = input.trim();
  if (m === "" || m === "." || !/^\d*\.?\d*$/.test(m)) return null;
  const [whole, frac = ""] = m.split(".");
  if (frac.length > AUSD_DECIMALS) return null;
  const padded = frac.padEnd(AUSD_DECIMALS, "0");
  return (
    BigInt(whole || "0") * 10n ** BigInt(AUSD_DECIMALS) + BigInt(padded || "0")
  );
}

export type FundResult = {
  action: "create" | "deposit";
  approveTx: Hex | null;
  txHash: Hex;
  /** AUSD (6dp) actually sent. Less than asked when the wallet held less. */
  amount6dp: bigint;
  /** What the caller asked for. */
  requested6dp: bigint;
};

/** The few client methods fundPerpl uses; a test passes fakes. */
export interface FundClients {
  pub: {
    readContract: (a: never) => Promise<unknown>;
    simulateContract: (a: never) => Promise<unknown>;
    waitForTransactionReceipt: (a: {
      hash: Hex;
    }) => Promise<{ status: string }>;
  };
  wallet: { writeContract: (a: never) => Promise<Hex> };
}

/** Thrown before anything is sent, so nothing has moved. */
export class DepositNotSent extends Error {
  readonly nothingSent = true;
  constructor(
    message: string,
    readonly code: "no_ausd" | "below_min_for_new_account" | "unmeasured",
  ) {
    super(message);
    this.name = "DepositNotSent";
  }
}

/** The name of the contract error behind a revert, if viem could decode one. */
export function revertName(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const hit = err.walk((e) => e instanceof ContractFunctionRevertedError);
  return hit instanceof ContractFunctionRevertedError
    ? (hit.data?.errorName ?? null)
    : null;
}

/**
 * The wallet's Perpl account id, or null when it has none.
 *
 * getAccountByAddr reverts AccountDoesNotExist(address) for a wallet with no
 * account, so that one revert is "no account". Any other failure (an RPC error,
 * a different revert) is NOT "no account" and is rethrown: guessing wrong here
 * sends createAccount to a wallet that has one, which is the bug this fixes.
 */
export async function readPerplAccountId(
  pub: FundClients["pub"],
  owner: `0x${string}`,
): Promise<bigint | null> {
  try {
    const info = (await pub.readContract({
      address: PERPL_EXCHANGE_ADDRESS,
      abi: PERPL_ABI,
      functionName: "getAccountByAddr",
      args: [owner],
    } as never)) as { accountId: bigint };
    return info.accountId > 0n ? info.accountId : null;
  } catch (e) {
    if (revertName(e) === "AccountDoesNotExist") return null;
    throw e;
  }
}

/**
 * Approve AUSD then open (or top up) the hunter's Perpl account.
 *
 * Perpl has two entry points: createAccount (reverts AccountExists if the wallet
 * already has one) and depositCollateral (reverts AccountDoesNotExist if not).
 * The account is READ FIRST and the right one is called. The earlier version
 * guessed by simulating createAccount, then fell back to depositCollateral and,
 * when that failed too, threw the createAccount error — so a returning hunter
 * whose deposit failed for any other reason was told "createAccount reverted".
 *
 * The amount is capped at the wallet's AUSD. The plan sizes the deposit from a
 * quote, and a swap can land a few percent under it; asking for more than is
 * held reverts the whole deposit (ERC20InsufficientBalance) and strands the
 * hunter holding AUSD they cannot post.
 *
 * Only a transaction that SIMULATES cleanly is ever sent.
 */
export async function fundPerpl(
  account: LocalAccount,
  amount6dp: bigint,
  clients?: FundClients,
): Promise<FundResult> {
  const { pub, wallet } = clients ?? {
    pub: publicClient() as unknown as FundClients["pub"],
    wallet: walletClientFor(account) as unknown as FundClients["wallet"],
  };

  const [balance, accountId] = await Promise.all([
    pub.readContract({
      address: AUSD_ADDRESS,
      abi: AUSD_ABI,
      functionName: "balanceOf",
      args: [account.address],
    } as never) as Promise<bigint>,
    readPerplAccountId(pub, account.address),
  ]);

  const amount = amount6dp < balance ? amount6dp : balance;
  if (amount <= 0n) {
    throw new DepositNotSent("No AUSD in the wallet to deposit.", "no_ausd");
  }
  if (accountId === null && amount < MIN_DEPOSIT_6DP) {
    // Perpl will not open an account under its minimum. Say so before paying
    // for an approval that cannot lead anywhere.
    throw new DepositNotSent(
      `Opening a Perpl account takes at least 10 AUSD; this deposit is ${formatAusd(amount)}.`,
      "below_min_for_new_account",
    );
  }

  const allowance = (await pub.readContract({
    address: AUSD_ADDRESS,
    abi: AUSD_ABI,
    functionName: "allowance",
    args: [account.address, PERPL_EXCHANGE_ADDRESS],
  } as never)) as bigint;

  let approveTx: Hex | null = null;
  if (allowance < amount) {
    approveTx = await wallet.writeContract({
      address: AUSD_ADDRESS,
      abi: AUSD_ABI,
      functionName: "approve",
      args: [PERPL_EXCHANGE_ADDRESS, amount],
    } as never);
    const r = await pub.waitForTransactionReceipt({ hash: approveTx });
    if (r.status !== "success") throw new Error("AUSD approval failed");
  }

  const functionName =
    accountId === null
      ? ("createAccount" as const)
      : ("depositCollateral" as const);
  const call = {
    address: PERPL_EXCHANGE_ADDRESS,
    abi: PERPL_ABI,
    functionName,
    args: [amount],
  };
  await pub.simulateContract({ account: account.address, ...call } as never);
  const txHash = await wallet.writeContract(call as never);
  const r = await pub.waitForTransactionReceipt({ hash: txHash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return {
    action: accountId === null ? "create" : "deposit",
    approveTx,
    txHash,
    amount6dp: amount,
    requested6dp: amount6dp,
  };
}

function formatAusd(a6: bigint): string {
  const whole = a6 / 10n ** BigInt(AUSD_DECIMALS);
  const frac = (a6 % 10n ** BigInt(AUSD_DECIMALS))
    .toString()
    .padStart(AUSD_DECIMALS, "0")
    .slice(0, 2);
  return `${whole}.${frac} AUSD`;
}

export function explainDepositError(err: unknown, lang: "es" | "en"): string {
  const es = lang === "es";
  if (err instanceof DepositNotSent) {
    if (err.code === "unmeasured")
      return es
        ? "No pudimos confirmar cuánto AUSD dio el cambio, así que no se depositó nada. Tu AUSD sigue en tu cartera."
        : "We couldn't confirm how much AUSD the swap delivered, so nothing was deposited. Your AUSD is still in your wallet.";
    if (err.code === "no_ausd")
      return es
        ? "No tienes AUSD en tu cartera. Cambia MON a AUSD primero."
        : "No AUSD in your wallet. Swap some MON to AUSD first.";
    return es
      ? "Para abrir una cuenta en Perpl se necesitan al menos 10 AUSD. Cambia más MON primero."
      : "Opening a Perpl account takes at least 10 AUSD. Swap more MON first.";
  }
  // Perpl's and the token's own named errors beat string-matching on the text.
  switch (revertName(err)) {
    case "AccountExists":
      return es
        ? "Ya tienes una cuenta en Perpl. Tu AUSD sigue en tu cartera; vuelve a intentar para depositarlo en esa cuenta."
        : "You already have a Perpl account. Your AUSD is still in your wallet; try again to deposit it into that account.";
    case "AccountDoesNotExist":
      return es
        ? "Todavía no tienes cuenta en Perpl. Vuelve a intentar para abrirla."
        : "You don't have a Perpl account yet. Try again to open one.";
    case "ERC20InsufficientBalance":
    case "InsufficientFunds":
      return es
        ? "No tienes suficiente AUSD para ese depósito. Cambia más MON primero."
        : "Not enough AUSD in your wallet for that deposit. Swap more MON first.";
    case "ERC20InsufficientAllowance":
      return es
        ? "El permiso para mover tu AUSD no alcanzó. Vuelve a intentar."
        : "The approval to move your AUSD was too small. Try again.";
    case "AccountFrozen":
    case "AddressBlocked":
      return es
        ? "Perpl no permite depositar con esta cuenta ahora."
        : "Perpl is not accepting deposits from this account right now.";
    case "ExchangeHalted":
      return es
        ? "Perpl está en pausa. Intenta más tarde."
        : "Perpl is paused right now. Try again later.";
  }
  const msg = String(
    (err as { shortMessage?: string; message?: string })?.shortMessage ??
      (err as Error)?.message ??
      err,
  );
  if (/reject|denied|cancel|User/i.test(msg))
    return es
      ? "Cancelaste la firma. Toca de nuevo para reintentar."
      : "You cancelled the signature. Tap again to retry.";
  if (/insufficient|balance|exceeds|transfer amount/i.test(msg))
    return es
      ? "No tienes suficiente AUSD. Cambia más MON primero."
      : "Not enough AUSD in your wallet. Swap more MON first.";
  return es
    ? `Falló el depósito: ${msg.slice(0, 140)}`
    : `Deposit failed: ${msg.slice(0, 140)}`;
}

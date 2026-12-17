import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AUSD_ABI,
  AUSD_ADDRESS,
  DepositNotSent,
  PERPL_ABI,
  PERPL_EXCHANGE_ADDRESS,
  explainDepositError,
  fundPerpl,
  readPerplAccountId,
  revertName,
  type FundClients,
} from "@/lib/cota/deposit";
import {
  ORDER_HEADROOM_BPS,
  orderNotionalAfterDeposit,
  type Plan,
} from "@/lib/cota/oneclick";

const RPC = process.env.FORK_RPC_URL;
const d = RPC ? describe : describe.skip;

const chain = defineChain({
  id: 143,
  name: "Monad fork",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [RPC ?? "http://127.0.0.1:8549"] } },
});
const pub = createPublicClient({ chain, transport: http(RPC) });
const rpc = (method: string, params: unknown[]) =>
  pub.request({ method, params } as never) as Promise<unknown>;

// The real wallet from the 2026-12-07 failure. Read-only here: its real
// account id is checked, never written to.
const USER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;

function clientsFor(key: Hex): {
  clients: FundClients;
  address: `0x${string}`;
} {
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain, transport: http(RPC) });
  return {
    address: account.address,
    clients: {
      pub: pub as unknown as FundClients["pub"],
      wallet: wallet as unknown as FundClients["wallet"],
    },
  };
}

async function giveAusd(to: `0x${string}`, amount: bigint) {
  // The exchange holds all collateral; borrow from it on the LOCAL fork only.
  await rpc("anvil_impersonateAccount", [PERPL_EXCHANGE_ADDRESS]);
  await rpc("anvil_setBalance", [
    PERPL_EXCHANGE_ADDRESS,
    "0x56BC75E2D63100000",
  ]);
  const w = createWalletClient({ chain, transport: http(RPC) });
  const hash = await w.writeContract({
    account: PERPL_EXCHANGE_ADDRESS,
    address: AUSD_ADDRESS,
    abi: [
      {
        name: "transfer",
        type: "function",
        stateMutability: "nonpayable",
        inputs: [
          { name: "to", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        outputs: [{ name: "", type: "bool" }],
      },
    ],
    functionName: "transfer",
    args: [to, amount],
  });
  await pub.waitForTransactionReceipt({ hash });
}

const ausdOf = (a: `0x${string}`) =>
  pub.readContract({
    address: AUSD_ADDRESS,
    abi: AUSD_ABI,
    functionName: "balanceOf",
    args: [a],
  }) as Promise<bigint>;

const venueBalance = async (a: `0x${string}`) =>
  (
    (await pub.readContract({
      address: PERPL_EXCHANGE_ADDRESS,
      abi: PERPL_ABI,
      functionName: "getAccountByAddr",
      args: [a],
    })) as { balanceCNS: bigint }
  ).balanceCNS;

async function freshHunter(ausd: bigint) {
  const key = generatePrivateKey();
  const h = clientsFor(key);
  await rpc("anvil_setBalance", [
    h.address,
    "0x" + parseEther("10").toString(16),
  ]);
  if (ausd > 0n) await giveAusd(h.address, ausd);
  return { ...h, account: privateKeyToAccount(key) };
}

d("Perpl deposit on a fork of Monad mainnet", () => {
  it("reads the real account of the wallet that failed", async () => {
    expect(await readPerplAccountId(pub as never, USER)).toBe(5273n);
  });

  it("a wallet with no account gets none from a read", async () => {
    const h = await freshHunter(0n);
    expect(await readPerplAccountId(pub as never, h.address)).toBeNull();
  });

  it("new account: approve + createAccount on the real exchange", async () => {
    const h = await freshHunter(15_000_000n);
    const r = await fundPerpl(h.account, 12_078_927n, h.clients);
    expect(r.action).toBe("create");
    expect(r.amount6dp).toBe(12_078_927n);
    expect(await readPerplAccountId(pub as never, h.address)).toBeGreaterThan(
      0n,
    );
    expect(await venueBalance(h.address)).toBe(12_078_927n);
  });

  it("existing account + wallet short of the plan: deposits what it holds", async () => {
    // The exact 2026-12-07 state: account exists, wallet holds 11.519903 AUSD,
    // plan says 12.078927.
    const h = await freshHunter(10_000_000n);
    await fundPerpl(h.account, 10_000_000n, h.clients); // opens the account
    const before = await venueBalance(h.address);
    await giveAusd(h.address, 11_519_903n);
    expect(await ausdOf(h.address)).toBe(11_519_903n);

    const r = await fundPerpl(h.account, 12_078_927n, h.clients);
    expect(r.action).toBe("deposit");
    expect(r.amount6dp).toBe(11_519_903n);
    expect(await ausdOf(h.address)).toBe(0n);
    expect((await venueBalance(h.address)) - before).toBe(11_519_903n);
  });

  it("existing account + enough AUSD: tops up the planned amount", async () => {
    const h = await freshHunter(10_000_000n);
    await fundPerpl(h.account, 10_000_000n, h.clients);
    await giveAusd(h.address, 20_000_000n);
    const r = await fundPerpl(h.account, 12_078_927n, h.clients);
    expect(r.action).toBe("deposit");
    expect(r.amount6dp).toBe(12_078_927n);
    expect(await ausdOf(h.address)).toBe(20_000_000n - 12_078_927n);
  });

  it("new account under the 10 AUSD minimum: refused before any approval", async () => {
    const h = await freshHunter(5_000_000n);
    const err = await fundPerpl(h.account, 12_078_927n, h.clients).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(DepositNotSent);
    expect(
      await pub.readContract({
        address: AUSD_ADDRESS,
        abi: AUSD_ABI,
        functionName: "allowance",
        args: [h.address, PERPL_EXCHANGE_ADDRESS],
      }),
    ).toBe(0n);
  });

  it("order size after a short deposit fits the collateral really at the venue", async () => {
    // Existing account with 5 AUSD, plan expects +12.078927, wallet has 11.519903.
    const h = await freshHunter(10_000_000n);
    await fundPerpl(h.account, 10_000_000n, h.clients);
    const haveAtVenue = await venueBalance(h.address);
    await giveAusd(h.address, 11_519_903n);
    const planned = 12_078_927n;
    const tradeAusd6 = haveAtVenue + planned;
    const plan = {
      depositAusd6: planned,
      tradeAusd6,
      orderNotional6: (tradeAusd6 * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
    } as Plan;

    const r = await fundPerpl(h.account, planned, h.clients);
    const atVenue = await venueBalance(h.address);
    expect(atVenue).toBe(haveAtVenue + r.amount6dp);

    const sized = orderNotionalAfterDeposit(plan, r.amount6dp);
    // The unshrunk order would not fit; the shrunk one keeps the headroom.
    expect(plan.orderNotional6).toBeGreaterThan(
      (atVenue * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
    );
    expect(sized).toBe((atVenue * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n);
  });

  it("the original revert now decodes by name", async () => {
    // createAccount from a wallet that has an account: the live revert.
    const h = await freshHunter(10_000_000n);
    await fundPerpl(h.account, 10_000_000n, h.clients);
    const err = await pub
      .simulateContract({
        account: h.address,
        address: PERPL_EXCHANGE_ADDRESS,
        abi: PERPL_ABI,
        functionName: "createAccount",
        args: [10_000_000n],
      })
      .catch((e) => e);
    expect(revertName(err)).toBe("AccountExists");
    expect(explainDepositError(err, "en")).toMatch(
      /already have a Perpl account/,
    );
  });
});

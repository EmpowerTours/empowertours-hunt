import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  readSavings,
  save,
  SAVE_ASSETS,
  takeOut,
  type SaveAsset,
  type SaveClients,
} from "@/lib/cota/aave";

// Saving on the REAL Aave v3 Pool, on a local anvil fork of Monad mainnet.
// Nothing is sent to mainnet. See vitest.fork.config.ts for how to run it.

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

const TRANSFER = [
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
] as const;

/** A fresh wallet with gas and `amount` of the token, taken from Aave's own reserve on the fork. */
async function freshSaver(asset: SaveAsset, amount: bigint) {
  const account = privateKeyToAccount(generatePrivateKey());
  const { token, aToken } = SAVE_ASSETS[asset];
  await rpc("anvil_setBalance", [
    account.address,
    "0x" + parseEther("10").toString(16),
  ]);
  await rpc("anvil_impersonateAccount", [aToken]);
  await rpc("anvil_setBalance", [aToken, "0x56BC75E2D63100000"]);
  const from = createWalletClient({ chain, transport: http(RPC) });
  const hash = await from.writeContract({
    account: aToken,
    address: token,
    abi: TRANSFER,
    functionName: "transfer",
    args: [account.address, amount],
  });
  await pub.waitForTransactionReceipt({ hash });
  await rpc("anvil_stopImpersonatingAccount", [aToken]);
  const clients: SaveClients = {
    pub: pub as unknown as SaveClients["pub"],
    wallet: createWalletClient({
      account,
      chain,
      transport: http(RPC),
    }) as unknown as SaveClients["wallet"],
  };
  return { account, clients };
}

d("saving on Aave, on a fork of Monad mainnet", () => {
  for (const asset of ["AUSD", "USDC"] as const) {
    it(`${asset}: save, earn, take part out, take the rest out`, async () => {
      const h = await freshSaver(asset, 25_000_000n);
      const before = await readSavings(asset, h.account.address, h.clients.pub);
      expect(before.wallet).toBe(25_000_000n);
      expect(before.saved).toBe(0n);
      expect(before.open).toBe(true);
      expect(before.rateRay).toBeGreaterThan(0n);

      const r = await save(h.account, asset, 20_000_000n, h.clients);
      expect(r.approveTx).not.toBeNull();
      expect(r.amount).toBe(20_000_000n);
      const after = await readSavings(asset, h.account.address, h.clients.pub);
      expect(after.wallet).toBe(5_000_000n);
      // Aave rounds the credited balance by at most a unit or two.
      expect(after.saved).toBeGreaterThanOrEqual(19_999_998n);
      expect(after.saved).toBeLessThanOrEqual(20_000_002n);

      // Thirty days later the balance has grown by itself.
      await rpc("evm_increaseTime", [30 * 86_400]);
      await rpc("evm_mine", []);
      const later = await readSavings(asset, h.account.address, h.clients.pub);
      expect(later.saved).toBeGreaterThan(after.saved);

      const part = await takeOut(h.account, asset, 5_000_000n, h.clients);
      expect(part.all).toBe(false);
      const mid = await readSavings(asset, h.account.address, h.clients.pub);
      expect(mid.wallet).toBe(10_000_000n);

      const rest = await takeOut(h.account, asset, mid.saved, h.clients);
      expect(rest.all).toBe(true);
      const end = await readSavings(asset, h.account.address, h.clients.pub);
      expect(end.saved).toBe(0n);
      // Everything put in came back, plus the interest.
      expect(end.wallet).toBeGreaterThan(25_000_000n);
    });
  }
});

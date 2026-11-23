// ---------------------------------------------------------------------------
// Chip Board season settlement on chain: publish the two roots, then deliver every
// prize and trophy. Winners sign nothing: the relayer submits claimFor / mintFor and
// pays the gas; the contracts send prizes and trophies only to the winner.
//
// Re-runnable: what is already published, claimed or minted is read from the chain
// and skipped, so a run that stopped halfway is finished by running it again.
// Gas limits are estimate x 1.2: Monad charges the gas LIMIT, not the gas used.
// ---------------------------------------------------------------------------

import {
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import type { BuildOutput } from "./awards";

export const VAULT_ABI = parseAbi([
  "function publishResults(uint256 seasonId, bytes32 root, uint256 total)",
  "function claimFor(uint256 seasonId, address account, uint256 amount, bytes32[] proof)",
  "function claimed(uint256 seasonId, address account) view returns (bool)",
  "function seasons(uint256) view returns (uint64 endsAt, uint64 resultsAt, uint64 lastVetoAt, uint32 claimWindow, bool exists, bool swept, uint8 vetoes, bool kyc, bytes32 root, uint256 funded, uint256 total, uint256 claimed)",
  "function claimsOpenAt(uint256 seasonId) view returns (uint256)",
]);

export const TROPHY_ABI = parseAbi([
  "function publishAwards(uint256 seasonId, bytes32 root)",
  "function mintFor(uint256 seasonId, address account, uint8 kind, uint8 rank, bytes32[] proof) returns (uint256)",
  "function minted(uint256 seasonId, address account, uint8 kind, uint8 rank) view returns (bool)",
  "function awardsRoot(uint256 seasonId) view returns (bytes32)",
]);

export interface Chain {
  publicClient: PublicClient;
  /** The results/awards signer key (publishes roots only). */
  signer: WalletClient;
  /** The relayer key (pays gas for claims and mints; holds no special role). */
  relayer: WalletClient;
  vault: Address;
  trophy: Address;
}

type Log = (msg: string) => void;

async function send(
  c: Chain,
  wallet: WalletClient,
  address: Address,
  abi: typeof VAULT_ABI | typeof TROPHY_ABI,
  functionName: string,
  args: readonly unknown[],
): Promise<Hex> {
  const account = wallet.account!;
  const req = { address, abi, functionName, args, account } as never;
  const gas = await c.publicClient.estimateContractGas(req);
  const hash = await wallet.writeContract({
    ...(req as object),
    chain: wallet.chain,
    gas: (gas * 12n) / 10n,
  } as never);
  const rcpt = await c.publicClient.waitForTransactionReceipt({ hash });
  if (rcpt.status !== "success")
    throw new Error(`${functionName} reverted: ${hash}`);
  return hash;
}

/** Publish both roots. A root already on chain is left alone (vault results are final
 *  once published; a correction goes through the owner's veto first). */
export async function publishRoots(
  c: Chain,
  seasonId: bigint,
  out: BuildOutput,
  log: Log = () => {},
) {
  if (out.unmapped.length)
    throw new Error(`players without a wallet: ${out.unmapped.join(", ")}`);
  const onTrophy = await c.publicClient.readContract({
    address: c.trophy,
    abi: TROPHY_ABI,
    functionName: "awardsRoot",
    args: [seasonId],
  });
  if (onTrophy !== out.trophies.root) {
    log(
      `trophy awards: ${await send(c, c.signer, c.trophy, TROPHY_ABI, "publishAwards", [seasonId, out.trophies.root])}`,
    );
  } else log("trophy awards already published");

  if (out.prizes) {
    const s = await c.publicClient.readContract({
      address: c.vault,
      abi: VAULT_ABI,
      functionName: "seasons",
      args: [seasonId],
    });
    const [, resultsAt, , , , , , , root] = s;
    if (resultsAt === 0n) {
      log(
        `prize results: ${await send(c, c.signer, c.vault, VAULT_ABI, "publishResults", [seasonId, out.prizes.root, out.prizes.total])}`,
      );
    } else if (root !== out.prizes.root) {
      throw new Error(
        "a DIFFERENT prize root is already published; the owner must veto it first",
      );
    } else log("prize results already published");
  }
}

/** Mint every trophy and pay every prize that is due and not yet delivered. */
export async function deliver(
  c: Chain,
  seasonId: bigint,
  out: BuildOutput,
  log: Log = () => {},
) {
  const result = { minted: 0, claimed: 0, skipped: 0, waiting: false };
  for (const l of out.trophies.leaves) {
    const done = await c.publicClient.readContract({
      address: c.trophy,
      abi: TROPHY_ABI,
      functionName: "minted",
      args: [seasonId, l.account, l.kind, l.rank],
    });
    if (done) {
      result.skipped++;
      continue;
    }
    await send(c, c.relayer, c.trophy, TROPHY_ABI, "mintFor", [
      seasonId,
      l.account,
      l.kind,
      l.rank,
      l.proof,
    ]);
    result.minted++;
  }
  if (out.prizes) {
    const opens = await c.publicClient.readContract({
      address: c.vault,
      abi: VAULT_ABI,
      functionName: "claimsOpenAt",
      args: [seasonId],
    });
    const now = (await c.publicClient.getBlock()).timestamp;
    if (opens === 0n || now < opens) {
      result.waiting = true;
      log(`prizes wait for the 24 h check window (opens at ${opens})`);
      return result;
    }
    for (const l of out.prizes.leaves) {
      const done = await c.publicClient.readContract({
        address: c.vault,
        abi: VAULT_ABI,
        functionName: "claimed",
        args: [seasonId, l.account],
      });
      if (done) {
        result.skipped++;
        continue;
      }
      await send(c, c.relayer, c.vault, VAULT_ABI, "claimFor", [
        seasonId,
        l.account,
        l.amount,
        l.proof,
      ]);
      result.claimed++;
    }
  }
  log(
    `delivered: ${result.minted} trophies, ${result.claimed} prizes, ${result.skipped} already done`,
  );
  return result;
}

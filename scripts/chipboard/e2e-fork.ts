// End-to-end Chip Board season settlement against a local fork of Monad:
//   anvil --fork-url https://rpc.monad.xyz --port 8547   (in another shell)
//   (cd contracts && forge build)
//   npx tsx scripts/chipboard/e2e-fork.ts
//
// Deploys the real ChipBoardPrizeVault and ChipBoardTrophy, funds a season, builds the
// award trees with lib/chipboard/awards.ts and settles them with lib/chipboard/publish.ts
// exactly as production will, then checks every balance and trophy. Uses anvil's unlocked
// test accounts through eth_sendTransaction, so no key appears here.

import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { buildSeasonTrees, type ServerAward } from "../../lib/chipboard/awards";
import { deliver, publishRoots, type Chain } from "../../lib/chipboard/publish";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8547";

function artifact(path: string): { abi: unknown[]; bytecode: Hex } {
  const j = JSON.parse(readFileSync(`contracts/out/${path}`, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

async function main() {
  const pub = createPublicClient({ transport: http(RPC) });
  const chainId = await pub.getChainId();
  const accounts = (await pub.request({
    method: "eth_accounts",
  } as never)) as Address[];
  const [owner, signer, relayer, treasury, ...players] = accounts;
  const chain = {
    id: chainId,
    name: "fork",
    nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  } as const;
  const w = (a: Address) =>
    createWalletClient({ account: a, chain, transport: http(RPC) });

  async function deploy(path: string, args: unknown[]): Promise<Address> {
    const a = artifact(path);
    const hash = await w(owner).deployContract({
      abi: a.abi as never,
      bytecode: a.bytecode,
      args: args as never,
    });
    const r = await pub.waitForTransactionReceipt({ hash });
    return r.contractAddress!;
  }
  const token = await deploy("ChipBoardPrizeVault.t.sol/MockWMON.json", []);
  const vault = await deploy(
    "ChipBoardPrizeVault.sol/ChipBoardPrizeVault.json",
    [
      token,
      owner,
      treasury,
      signer,
      "0x0000000000000000000000000000000000000000",
    ],
  );
  const trophy = await deploy("ChipBoardTrophy.sol/ChipBoardTrophy.json", [
    owner,
    signer,
  ]);
  console.log(
    `chain ${chainId} | token ${token} | vault ${vault} | trophy ${trophy}`,
  );

  const erc20 = parseAbi([
    "function mint(address,uint256)",
    "function approve(address,uint256) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
  ]);
  const vaultAdmin = parseAbi([
    "function createSeason(uint256,uint64,uint64)",
    "function fund(uint256,uint256)",
  ]);
  const erc721 = parseAbi([
    "function ownerOf(uint256) view returns (address)",
    "function totalMinted() view returns (uint256)",
  ]);
  const tx = async (
    from: Address,
    address: Address,
    abi: never,
    functionName: string,
    args: unknown[],
  ) =>
    pub.waitForTransactionReceipt({
      hash: await w(from).writeContract({
        address,
        abi,
        functionName,
        args,
      } as never),
    });

  const SEASON = 1n;
  const now = (await pub.getBlock()).timestamp;
  await tx(owner, vault, vaultAdmin as never, "createSeason", [
    SEASON,
    now + 60n,
    30n * 86400n,
  ]);
  const POOL = 1000n * 10n ** 18n;
  await tx(owner, token, erc20 as never, "mint", [treasury, POOL]);
  await tx(treasury, token, erc20 as never, "approve", [vault, POOL]);
  await tx(treasury, vault, vaultAdmin as never, "fund", [SEASON, POOL]);

  // What /season serves when the season ends (player ids -> wallets from the DB in production).
  const e18 = 10n ** 18n;
  const awards: ServerAward[] = [
    { player: "p0", kind: 0, rank: 1, prizeWei: (250n * e18).toString() },
    { player: "p1", kind: 0, rank: 2, prizeWei: (150n * e18).toString() },
    { player: "p2", kind: 0, rank: 3, prizeWei: (100n * e18).toString() },
    { player: "p0", kind: 1, rank: 1, prizeWei: (150n * e18).toString() },
    { player: "p3", kind: 2, rank: 1, prizeWei: (100n * e18).toString() },
    { player: "p1", kind: 3, rank: 1, prizeWei: (40n * e18).toString() },
    ...["p0", "p1", "p2", "p3", "p4"].map((p) => ({
      player: p,
      kind: 4,
      rank: 0,
    })),
  ];
  const wallets = new Map(
    ["p0", "p1", "p2", "p3", "p4"].map((p, i) => [p, players[i]]),
  );
  const out = buildSeasonTrees({ seasonId: SEASON, awards, wallets });

  const c: Chain = {
    publicClient: pub as never,
    signer: w(signer) as never,
    relayer: w(relayer) as never,
    vault,
    trophy,
  };
  await pub.request({ method: "evm_increaseTime", params: [61] } as never);
  await pub.request({ method: "evm_mine", params: [] } as never);
  await publishRoots(c, SEASON, out, console.log);
  const first = await deliver(c, SEASON, out, console.log);
  if (!first.waiting || first.minted !== 11)
    throw new Error(
      `expected 11 trophies and prizes waiting, got ${JSON.stringify(first)}`,
    );

  await pub.request({
    method: "evm_increaseTime",
    params: [24 * 3600 + 1],
  } as never);
  await pub.request({ method: "evm_mine", params: [] } as never);
  const second = await deliver(c, SEASON, out, console.log);
  if (second.claimed !== 4)
    throw new Error(`expected 4 prize claims, got ${JSON.stringify(second)}`);
  const again = await deliver(c, SEASON, out, console.log);
  if (again.minted + again.claimed !== 0)
    throw new Error("re-run delivered twice");

  const want: Array<[number, bigint]> = [
    [0, 400n],
    [1, 190n],
    [2, 100n],
    [3, 100n],
    [4, 0n],
  ];
  for (const [i, amt] of want) {
    const bal = (await pub.readContract({
      address: token,
      abi: erc20,
      functionName: "balanceOf",
      args: [players[i]],
    })) as bigint;
    if (bal !== amt * e18)
      throw new Error(`player ${i}: ${bal} != ${amt * e18}`);
  }
  const relayerTok = (await pub.readContract({
    address: token,
    abi: erc20,
    functionName: "balanceOf",
    args: [relayer],
  })) as bigint;
  if (relayerTok !== 0n) throw new Error("relayer received prize money");
  const n = (await pub.readContract({
    address: trophy,
    abi: erc721,
    functionName: "totalMinted",
  })) as bigint;
  const owners = new Set<string>();
  for (let id = 1n; id <= n; id++)
    owners.add(
      (
        (await pub.readContract({
          address: trophy,
          abi: erc721,
          functionName: "ownerOf",
          args: [id],
        })) as string
      ).toLowerCase(),
    );
  if (n !== 11n || owners.size !== 5)
    throw new Error(`trophies: ${n} minted to ${owners.size} players`);
  console.log(
    "E2E OK: 790 WMON paid to 4 winners (p0 summed 400), 11 soulbound trophies and badges to 5 players, re-run is a no-op, relayer kept nothing",
  );
}

main().catch((e) => {
  console.error("E2E FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});

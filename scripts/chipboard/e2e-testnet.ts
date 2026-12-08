// End-to-end Chip Board season settlement on Monad TESTNET (10143), against the deployed
// contracts. A real network cannot skip the 24 h check window, so it runs in two phases:
//
//   npx tsx scripts/chipboard/e2e-testnet.ts start    create + fund a season, wait for it to
//                                                     end, publish both roots, mint trophies
//   npx tsx scripts/chipboard/e2e-testnet.ts finish   (>= 24 h later) pay prizes, check
//                                                     balances and trophies, re-run is a no-op
//
// Builds the trees with lib/chipboard/awards.ts and settles with lib/chipboard/publish.ts
// exactly as production will. The testnet deployer holds every role here (owner, treasury,
// results/awards signer) and also acts as relayer. Its key is read from
// ~/.empowertours/chipboard/testnet-deployer.json and never printed. Players are keyless
// addresses derived from fixed labels: winners sign nothing, so none is needed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildSeasonTrees, type ServerAward } from "../../lib/chipboard/awards";
import { deliver, publishRoots, type Chain } from "../../lib/chipboard/publish";

const RPC = "https://testnet-rpc.monad.xyz";
const TOKEN: Address = "0xFDE98c8F8f2b157C19669Cf3eeBc0b1879071Cac";
const VAULT: Address = "0xbD4e7C631079C929405B21c76aF27752Ba2B6c6F";
const TROPHY: Address = "0x7d7cc0C0E47D40323e42D289E8d8a7e3Fc8fae26";
const KEY_FILE = `${homedir()}/.empowertours/chipboard/testnet-deployer.json`;
const STATE_FILE = `${homedir()}/.empowertours/chipboard/e2e-testnet-state.json`;
const e18 = 10n ** 18n;
const POOL = 1000n * e18;

const monadTestnet = defineChain({
  id: 10143,
  name: "Monad Testnet",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});

const erc20 = parseAbi([
  "function mint(address,uint256)",
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);
const vaultAdmin = parseAbi([
  "function createSeason(uint256,uint64,uint64)",
  "function fund(uint256,uint256)",
]);
const trophyRead = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function totalMinted() view returns (uint256)",
]);

const PLAYERS = ["p0", "p1", "p2", "p3", "p4"];
const player = (p: string): Address =>
  getAddress(`0x${keccak256(toBytes(`chipboard-testnet-${p}`)).slice(-40)}`);

const awards: ServerAward[] = [
  { player: "p0", kind: 0, rank: 1, prizeWei: (250n * e18).toString() },
  { player: "p1", kind: 0, rank: 2, prizeWei: (150n * e18).toString() },
  { player: "p2", kind: 0, rank: 3, prizeWei: (100n * e18).toString() },
  { player: "p0", kind: 1, rank: 1, prizeWei: (150n * e18).toString() },
  { player: "p3", kind: 2, rank: 1, prizeWei: (100n * e18).toString() },
  { player: "p1", kind: 3, rank: 1, prizeWei: (40n * e18).toString() },
  ...PLAYERS.map((p) => ({ player: p, kind: 4, rank: 0 })),
];
// Expected prize per player (p0 wins two prizes, summed into one leaf).
const WANT: Array<[string, bigint]> = [
  ["p0", 400n],
  ["p1", 190n],
  ["p2", 100n],
  ["p3", 100n],
  ["p4", 0n],
];

async function main() {
  const phase = process.argv[2];
  if (phase !== "start" && phase !== "finish")
    throw new Error("usage: e2e-testnet.ts start|finish");

  const pub = createPublicClient({ chain: monadTestnet, transport: http(RPC) });
  if ((await pub.getChainId()) !== 10143) throw new Error("not Monad testnet");
  const key = JSON.parse(readFileSync(KEY_FILE, "utf8"))[0].private_key as Hex;
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({
    account,
    chain: monadTestnet,
    transport: http(RPC),
  });
  const c: Chain = {
    publicClient: pub as never,
    signer: wallet as never,
    relayer: wallet as never,
    vault: VAULT,
    trophy: TROPHY,
  };
  const wallets = new Map(PLAYERS.map((p) => [p, player(p)]));

  const tx = async (
    address: Address,
    abi: never,
    functionName: string,
    args: unknown[],
  ) => {
    const req = { address, abi, functionName, args, account } as never;
    const gas = await pub.estimateContractGas(req);
    const hash = await wallet.writeContract({
      ...(req as object),
      gas: (gas * 12n) / 10n,
    } as never);
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success")
      throw new Error(`${functionName} reverted: ${hash}`);
    console.log(`  ${functionName}: ${hash}`);
  };

  if (phase === "start") {
    if (existsSync(STATE_FILE)) {
      const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
      console.log(`resuming season ${s.seasonId}`);
    } else {
      const now = (await pub.getBlock()).timestamp;
      const seasonId = now; // unique per run; fits the trophy's uint32 season id
      writeFileSync(
        STATE_FILE,
        JSON.stringify({
          seasonId: seasonId.toString(),
          endsAt: (now + 45n).toString(),
        }),
      );
      console.log(`season ${seasonId}: create, fund ${POOL / e18} mock WMON`);
      await tx(VAULT, vaultAdmin as never, "createSeason", [
        seasonId,
        now + 45n,
        30n * 86400n,
      ]);
      await tx(TOKEN, erc20 as never, "mint", [account.address, POOL]);
      await tx(TOKEN, erc20 as never, "approve", [VAULT, POOL]);
      await tx(VAULT, vaultAdmin as never, "fund", [seasonId, POOL]);
    }
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    const seasonId = BigInt(s.seasonId);
    const endsAt = BigInt(s.endsAt);
    for (;;) {
      const now = (await pub.getBlock()).timestamp;
      if (now >= endsAt) break;
      console.log(`  waiting ${endsAt - now}s for the season to end`);
      await new Promise((r) => setTimeout(r, Number(endsAt - now + 3n) * 1000));
    }
    const out = buildSeasonTrees({ seasonId, awards, wallets });
    await publishRoots(c, seasonId, out, console.log);
    const r = await deliver(c, seasonId, out, console.log);
    if (!r.waiting || r.minted + r.skipped !== 11)
      throw new Error(
        `expected 11 trophies and prizes waiting, got ${JSON.stringify(r)}`,
      );
    const opens = await pub.readContract({
      address: VAULT,
      abi: parseAbi(["function claimsOpenAt(uint256) view returns (uint256)"]),
      functionName: "claimsOpenAt",
      args: [seasonId],
    });
    console.log(
      `START OK: season ${seasonId} published, 11 trophies minted; prizes open at ${new Date(Number(opens) * 1000).toISOString()}`,
    );
    return;
  }

  const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  const seasonId = BigInt(s.seasonId);
  const out = buildSeasonTrees({ seasonId, awards, wallets });
  const r = await deliver(c, seasonId, out, console.log);
  if (r.waiting) throw new Error("check window still open; run finish later");
  const again = await deliver(c, seasonId, out, console.log);
  if (again.minted + again.claimed !== 0)
    throw new Error("re-run delivered twice");
  for (const [p, amt] of WANT) {
    const bal = (await pub.readContract({
      address: TOKEN,
      abi: erc20,
      functionName: "balanceOf",
      args: [player(p)],
    })) as bigint;
    if (bal !== amt * e18) throw new Error(`${p}: ${bal} != ${amt * e18}`);
  }
  // Trophies of this season are the last 11 minted, all to the 5 players.
  const n = (await pub.readContract({
    address: TROPHY,
    abi: trophyRead,
    functionName: "totalMinted",
  })) as bigint;
  const owners = new Set<string>();
  for (let id = n - 10n; id <= n; id++)
    owners.add(
      (
        (await pub.readContract({
          address: TROPHY,
          abi: trophyRead,
          functionName: "ownerOf",
          args: [id],
        })) as string
      ).toLowerCase(),
    );
  const expected = new Set(PLAYERS.map((p) => player(p).toLowerCase()));
  if (owners.size !== 5 || [...owners].some((o) => !expected.has(o)))
    throw new Error(`trophies went to ${[...owners].join(", ")}`);
  console.log(
    `E2E OK on testnet: season ${seasonId}, 790 mock WMON paid to 4 winners (p0 summed 400), 11 soulbound trophies to 5 players, re-run is a no-op`,
  );
}

main().catch((e) => {
  console.error("E2E FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});

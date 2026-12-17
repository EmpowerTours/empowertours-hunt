// ---------------------------------------------------------------------------
// Chip Board season results -> the two on-chain award lists.
//
// The game server's /season results are per player id; this turns them into:
//   - the PRIZE tree for ChipBoardPrizeVault: one leaf per wallet,
//     (seasonId, account, amount), prizes from several boards summed, because the
//     vault allows one claim per wallet per season;
//   - the TROPHY tree for ChipBoardTrophy: one leaf per award,
//     (seasonId, account, kind, rank).
//
// Leaves are double-hashed and pairs hashed in sorted order, exactly what
// OpenZeppelin's MerkleProof.verify checks on chain. Pure functions: no I/O.
// ---------------------------------------------------------------------------

import {
  encodeAbiParameters,
  keccak256,
  concat,
  type Address,
  type Hex,
} from "viem";

/** One line of the game server's season results. */
export interface ServerAward {
  player: string;
  kind: number; // 0 score, 1 accuracy, 2 best round, 3 weekly, 4 season player badge
  rank: number;
  prizeWei?: string;
}

export interface PrizeLeaf {
  account: Address;
  amount: bigint;
}

export interface TrophyLeaf {
  account: Address;
  kind: number;
  rank: number;
}

export interface Tree<L> {
  root: Hex;
  leaves: Array<L & { proof: Hex[] }>;
}

export const MAX_KIND = 4;

export function prizeLeafHash(seasonId: bigint, l: PrizeLeaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }],
      [seasonId, l.account, l.amount],
    ),
  );
  return keccak256(inner);
}

export function trophyLeafHash(seasonId: bigint, l: TrophyLeaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "uint8" },
        { type: "uint8" },
      ],
      [seasonId, l.account, l.kind, l.rank],
    ),
  );
  return keccak256(inner);
}

function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b)
    ? keccak256(concat([a, b]))
    : keccak256(concat([b, a]));
}

/** Root and a proof per leaf. Leaves are sorted first, so the root never depends on input order. */
export function buildTree(hashes: Hex[]): {
  root: Hex;
  proofs: Map<Hex, Hex[]>;
} {
  if (hashes.length === 0) throw new Error("no leaves");
  if (new Set(hashes).size !== hashes.length) throw new Error("duplicate leaf");
  let level = [...hashes].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
  const proofs = new Map<Hex, Hex[]>(level.map((h) => [h, []]));
  // where each original leaf currently sits in the level
  let pos = new Map<Hex, number>(level.map((h, i) => [h, i]));
  while (level.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(
        i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i],
      );
    }
    const nextPos = new Map<Hex, number>();
    for (const [leaf, i] of pos) {
      const sib = i ^ 1;
      if (sib < level.length) proofs.get(leaf)!.push(level[sib]);
      nextPos.set(leaf, i >> 1);
    }
    pos = nextPos;
    level = next;
  }
  return { root: level[0], proofs };
}

/** Same check the contracts run. */
export function verify(proof: Hex[], root: Hex, leaf: Hex): boolean {
  let h = leaf;
  for (const p of proof) h = hashPair(h, p);
  return h === root;
}

export interface BuildInput {
  seasonId: bigint;
  awards: ServerAward[];
  /** player id -> wallet. Players missing here are reported, not guessed. */
  wallets: Map<string, Address>;
}

export interface BuildOutput {
  prizes: (Tree<PrizeLeaf> & { total: bigint }) | null;
  trophies: Tree<TrophyLeaf>;
  unmapped: string[]; // player ids with an award but no wallet: fix before publishing
}

export function buildSeasonTrees({
  seasonId,
  awards,
  wallets,
}: BuildInput): BuildOutput {
  const unmapped = new Set<string>();
  const prizeBy = new Map<Address, bigint>();
  const trophyLeaves: TrophyLeaf[] = [];
  const seenTrophy = new Set<string>();

  for (const a of awards) {
    if (!Number.isInteger(a.kind) || a.kind < 0 || a.kind > MAX_KIND)
      throw new Error(`bad kind ${a.kind}`);
    if (!Number.isInteger(a.rank) || a.rank < 0 || a.rank > 255)
      throw new Error(`bad rank ${a.rank}`);
    const account = wallets.get(a.player);
    if (!account) {
      unmapped.add(a.player);
      continue;
    }
    const key = `${account.toLowerCase()}:${a.kind}`;
    // The trophy contract mints one of each kind per player per season; a second award of
    // the same kind would be unmintable, so it is an input error, not something to drop.
    if (seenTrophy.has(key))
      throw new Error(`player ${a.player} has two awards of kind ${a.kind}`);
    seenTrophy.add(key);
    trophyLeaves.push({ account, kind: a.kind, rank: a.rank });
    if (a.prizeWei) {
      const amt = BigInt(a.prizeWei);
      if (amt <= 0n) throw new Error(`non-positive prize for ${a.player}`);
      prizeBy.set(account, (prizeBy.get(account) ?? 0n) + amt);
    }
  }

  const tTree = buildTree(trophyLeaves.map((l) => trophyLeafHash(seasonId, l)));
  const trophies: Tree<TrophyLeaf> = {
    root: tTree.root,
    leaves: trophyLeaves.map((l) => ({
      ...l,
      proof: tTree.proofs.get(trophyLeafHash(seasonId, l))!,
    })),
  };

  let prizes: BuildOutput["prizes"] = null;
  if (prizeBy.size > 0) {
    const leaves = [...prizeBy].map(([account, amount]) => ({
      account,
      amount,
    }));
    const pTree = buildTree(leaves.map((l) => prizeLeafHash(seasonId, l)));
    prizes = {
      root: pTree.root,
      total: leaves.reduce((s, l) => s + l.amount, 0n),
      leaves: leaves.map((l) => ({
        ...l,
        proof: pTree.proofs.get(prizeLeafHash(seasonId, l))!,
      })),
    };
  }
  return { prizes, trophies, unmapped: [...unmapped].sort() };
}

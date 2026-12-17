import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  buildSeasonTrees,
  buildTree,
  prizeLeafHash,
  trophyLeafHash,
  verify,
  type ServerAward,
} from "./awards";

const A = "0x00000000000000000000000000000000000000a1" as Address;
const B = "0x00000000000000000000000000000000000000b2" as Address;
const C = "0x00000000000000000000000000000000000000c3" as Address;
const wallets = new Map<string, Address>([
  ["pa", A],
  ["pb", B],
  ["pc", C],
]);

const awards: ServerAward[] = [
  { player: "pa", kind: 0, rank: 1, prizeWei: "250" },
  { player: "pb", kind: 0, rank: 2, prizeWei: "150" },
  { player: "pa", kind: 1, rank: 1, prizeWei: "150" }, // pa wins two boards
  { player: "pc", kind: 3, rank: 1, prizeWei: "40" },
  { player: "pa", kind: 4, rank: 0 },
  { player: "pb", kind: 4, rank: 0 },
  { player: "pc", kind: 4, rank: 0 },
];

describe("buildTree", () => {
  it("proves every leaf, for every size", () => {
    for (let n = 1; n <= 17; n++) {
      const hashes = Array.from({ length: n }, (_, i) =>
        trophyLeafHash(1n, { account: A, kind: 4, rank: i }),
      );
      const { root, proofs } = buildTree(hashes);
      for (const h of hashes)
        expect(verify(proofs.get(h)!, root, h)).toBe(true);
    }
  });

  it("does not depend on input order and refuses duplicates", () => {
    const hs = [1, 2, 3, 4, 5].map((i) =>
      trophyLeafHash(1n, { account: B, kind: 4, rank: i }),
    );
    expect(buildTree(hs).root).toBe(buildTree([...hs].reverse()).root);
    expect(() => buildTree([hs[0], hs[0]])).toThrow(/duplicate/);
  });
});

describe("buildSeasonTrees", () => {
  it("sums a player's prizes into one claim and keeps one trophy per award", () => {
    const out = buildSeasonTrees({ seasonId: 1n, awards, wallets });
    expect(out.unmapped).toEqual([]);
    expect(out.prizes!.total).toBe(590n);
    const a = out.prizes!.leaves.find((l) => l.account === A)!;
    expect(a.amount).toBe(400n);
    expect(verify(a.proof, out.prizes!.root, prizeLeafHash(1n, a))).toBe(true);
    expect(out.trophies.leaves).toHaveLength(7);
    for (const l of out.trophies.leaves)
      expect(verify(l.proof, out.trophies.root, trophyLeafHash(1n, l))).toBe(
        true,
      );
  });

  it("reports players with no wallet instead of guessing", () => {
    const out = buildSeasonTrees({
      seasonId: 1n,
      awards,
      wallets: new Map([["pa", A]]),
    });
    expect(out.unmapped).toEqual(["pb", "pc"]);
  });

  it("rejects an award the trophy contract could never mint", () => {
    expect(() =>
      buildSeasonTrees({
        seasonId: 1n,
        awards: [...awards, { player: "pa", kind: 0, rank: 3 }],
        wallets,
      }),
    ).toThrow(/two awards of kind 0/);
    expect(() =>
      buildSeasonTrees({
        seasonId: 1n,
        awards: [{ player: "pa", kind: 9, rank: 1 }],
        wallets,
      }),
    ).toThrow(/bad kind/);
  });

  it("no prizes configured means no prize tree, trophies still built", () => {
    const out = buildSeasonTrees({
      seasonId: 2n,
      awards: awards.map(({ prizeWei: _p, ...a }) => a),
      wallets,
    });
    expect(out.prizes).toBeNull();
    expect(out.trophies.leaves.length).toBe(7);
  });

  it("season id is part of every leaf", () => {
    const s1 = buildSeasonTrees({ seasonId: 1n, awards, wallets });
    const s2 = buildSeasonTrees({ seasonId: 2n, awards, wallets });
    expect(s1.trophies.root).not.toBe(s2.trophies.root);
  });
});

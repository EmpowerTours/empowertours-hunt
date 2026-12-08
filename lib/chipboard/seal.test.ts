import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256 } from "viem";
import {
  foldHead,
  NB,
  pickLeafHash,
  PicksTracker,
  sealOf,
  type RoundPicks,
} from "./seal";

const chips = (band: number, n: number) =>
  Array.from({ length: NB }, (_, i) => (i === band ? n : 0));

describe("sealed picks", () => {
  it("takes the last placement before the lock and ignores later ones", () => {
    const locked: RoundPicks[] = [];
    const t = new PicksTracker((r) => locked.push(r));
    t.push({ ev: "open", t: 1, round: 5 });
    t.push({ ev: "place", t: 2, round: 5, player: "a", chips: chips(3, 10) });
    t.push({ ev: "place", t: 3, round: 5, player: "a", chips: chips(4, 25) });
    t.push({ ev: "place", t: 3, round: 5, player: "b", chips: chips(0, 5) });
    t.push({ ev: "place", t: 3, round: 6, player: "b", chips: chips(1, 7) });
    t.push({ ev: "lock", t: 4, round: 5 });
    t.push({ ev: "place", t: 5, round: 5, player: "c", chips: chips(2, 99) }); // never logged in practice
    expect(locked).toHaveLength(1);
    expect(locked[0].round).toBe(5n);
    expect([...locked[0].picks.keys()].sort()).toEqual(["a", "b"]);
    expect(locked[0].picks.get("a")).toEqual(chips(4, 25));
    const s = sealOf(locked[0])!;
    expect(s.players).toBe(2);
    expect(s.chips).toBe(30n);
  });

  it("does not seal an empty round or count a pick taken back", () => {
    expect(sealOf({ round: 1n, picks: new Map() })).toBeNull();
    expect(
      sealOf({ round: 1n, picks: new Map([["a", chips(0, 0)]]) }),
    ).toBeNull();
    const s = sealOf({
      round: 1n,
      picks: new Map([
        ["a", chips(0, 0)],
        ["b", chips(1, 4)],
      ]),
    })!;
    expect(s.players).toBe(1);
    expect(s.picksRoot).toBe(pickLeafHash(1n, "b", chips(1, 4))); // a single leaf is its own root
  });

  it("root does not depend on the order players were seen, and changes with any pick", () => {
    const a: [string, number[]] = ["a", chips(1, 4)];
    const b: [string, number[]] = ["b", chips(2, 9)];
    const r1 = sealOf({ round: 8n, picks: new Map([a, b]) })!.picksRoot;
    const r2 = sealOf({ round: 8n, picks: new Map([b, a]) })!.picksRoot;
    expect(r1).toBe(r2);
    expect(
      sealOf({ round: 8n, picks: new Map([a, ["b", chips(2, 10)]]) })!
        .picksRoot,
    ).not.toBe(r1);
    expect(sealOf({ round: 9n, picks: new Map([a, b]) })!.picksRoot).not.toBe(
      r1,
    );
  });

  it("rejects malformed picks", () => {
    expect(() => pickLeafHash(1n, "a", [1, 2])).toThrow();
    expect(() => pickLeafHash(1n, "a", chips(0, -1))).toThrow();
    expect(() => pickLeafHash(1n, "a", chips(0, 1.5))).toThrow();
  });

  it("folds the head exactly as the contract does", () => {
    const s = {
      round: 7n,
      picksRoot: keccak256("0x7237"),
      players: 3,
      chips: 120n,
    };
    const zero = `0x${"00".repeat(32)}` as const;
    const want = keccak256(
      encodeAbiParameters(
        [
          "bytes32",
          "uint64",
          "bytes32",
          "uint32",
          "uint64",
          "uint256",
          "uint256",
        ].map((type) => ({ type })),
        [zero, 7n, s.picksRoot, 3, 120n, 500n, 1_800_000_000n],
      ),
    );
    expect(foldHead(zero, s, 500n, 1_800_000_000n)).toBe(want);
  });
});

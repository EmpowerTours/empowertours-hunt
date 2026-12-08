// Sealed picks: the commitment the game server writes to a Monad Domain when a round locks.
// One leaf per player with chips in the round; the Merkle root, the player count and the chip
// total are what ChipBoardSealedPicks.seal records. Pure functions: no I/O.
//
// Everything here is rebuilt from the server's event log, so anyone holding the opened log can
// recompute every root and the contract's hash chain and compare them with what was sealed.

import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { buildTree } from "./awards";

/** Bands on the board (engine.NB in the Go server). */
export const NB = 12;

/** The event-log lines sealing reads. Other kinds and fields are ignored. */
export interface LogEvent {
  ev: string;
  t: number;
  round?: number;
  player?: string;
  chips?: number[];
}

export interface RoundPicks {
  round: bigint;
  /** player id -> chips per band, as accepted last before the lock. */
  picks: Map<string, number[]>;
}

export interface RoundSeal {
  round: bigint;
  picksRoot: Hex;
  players: number;
  chips: bigint;
}

/** keccak256(abi.encode(round, player, chips[12])). */
export function pickLeafHash(
  round: bigint,
  player: string,
  chips: number[],
): Hex {
  if (chips.length !== NB)
    throw new Error(`pick of ${player}: ${chips.length} bands, want ${NB}`);
  for (const c of chips)
    if (!Number.isInteger(c) || c < 0 || c > 0xffffffff)
      throw new Error(`pick of ${player}: bad chip count ${c}`);
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint64" }, { type: "string" }, { type: `uint32[${NB}]` }],
      [round, player, chips as never],
    ),
  );
}

/** The seal of one round, or null when nobody has chips in it (empty rounds are not sealed). */
export function sealOf({ round, picks }: RoundPicks): RoundSeal | null {
  const leaves: Hex[] = [];
  let chips = 0n;
  for (const [player, c] of picks) {
    const total = c.reduce((a, b) => a + b, 0);
    if (total === 0) continue; // a pick taken back before the lock
    leaves.push(pickLeafHash(round, player, c));
    chips += BigInt(total);
  }
  if (leaves.length === 0) return null;
  return {
    round,
    picksRoot: buildTree(leaves).root,
    players: leaves.length,
    chips,
  };
}

/**
 * Folds log events into picks per round. A "place" line carries the player's chips after the
 * placement, so the last one before the round's "lock" line is the pick. Feed events in log
 * order; `onLock` fires once per locked round with its final picks.
 */
export class PicksTracker {
  private open = new Map<number, Map<string, number[]>>();
  constructor(private onLock: (r: RoundPicks) => void) {}

  push(e: LogEvent): void {
    if (e.round === undefined) return;
    if (e.ev === "place" && e.player !== undefined && e.chips) {
      let m = this.open.get(e.round);
      if (!m) this.open.set(e.round, (m = new Map()));
      m.set(e.player, e.chips);
    } else if (e.ev === "lock") {
      this.onLock({
        round: BigInt(e.round),
        picks: this.open.get(e.round) ?? new Map(),
      });
      this.open.delete(e.round);
    } else if (e.ev === "void" || e.ev === "close") {
      this.open.delete(e.round); // voided before its lock, or already locked
    }
  }
}

/** One step of the contract's hash chain (ChipBoardSealedPicks.head). */
export function foldHead(
  prev: Hex,
  s: RoundSeal,
  sealedAtBlock: bigint,
  sealedAtTime: bigint,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint64" },
        { type: "bytes32" },
        { type: "uint32" },
        { type: "uint64" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [
        prev,
        s.round,
        s.picksRoot,
        s.players,
        s.chips,
        sealedAtBlock,
        sealedAtTime,
      ],
    ),
  );
}

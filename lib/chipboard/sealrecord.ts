// One line of the seals file the sealer writes and the verifier reads. Kept private until the
// picks are opened: `ephemeral` plus `rawTx` are what let anyone rebuild the ciphertext the L1
// ordered.

import { parseAbi, type Hex } from "viem";

export const sealedPicksAbi = parseAbi([
  "function seal(uint64 round, bytes32 picksRoot, uint32 players, uint64 chips)",
  "function head() view returns (bytes32)",
  "function lastRound() view returns (uint64)",
  "function sealedCount() view returns (uint64)",
  "event Sealed(uint64 indexed round, address indexed by, bytes32 picksRoot, uint32 players, uint64 chips, uint256 sealedAtBlock, uint256 sealedAtTime, bytes32 head)",
]);

export interface SealRecord {
  round: string;
  picksRoot: Hex;
  players: number;
  chips: string;
  /** Server time of the round's lock line, ms. */
  lockT: number;
  /** "sent" = ordered by the L1; "dry" = computed only; "failed" = the round stays unsealed. */
  status: "sent" | "dry" | "failed";
  error?: string;
  rawTx?: Hex;
  ephemeral?: Hex;
  l1TxHash?: Hex;
  domainTxHash?: Hex;
  l1Block?: string;
  /** L1 block time, seconds. */
  l1Time?: string;
  feeWei?: string;
  /** From reading the lock line to L1 inclusion, ms. */
  latencyMs?: number;
}

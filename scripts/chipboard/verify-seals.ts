// Verifier for Chip Board sealed picks. From the opened event log and the seals file it checks,
// for every sealed round, without trusting the game server or the domain operator:
//
//   1. the sealed root is the Merkle root of the picks the log shows at the round's lock;
//   2. the sealed transaction is seal(round, root, players, chips), to the expected contract,
//      signed by the expected sealer;
//   3. re-encrypting that transaction with the published one-time secret gives exactly the
//      bytes the Monad L1 ordered in the recorded L1 transaction (to the hub, for the domain);
//   4. that L1 block is earlier than the round's close in the log.
//
//   npx tsx scripts/chipboard/verify-seals.ts --log-dir <dir> --seals <file> \
//       --contract 0x.. --sealer 0x.. [--offline]
//
// --offline skips the L1 lookups (checks 3 and 4 need the network). Reads no key.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  decodeFunctionData,
  getAddress,
  http,
  parseTransaction,
  recoverTransactionAddress,
  type Address,
  type Hex,
} from "viem";
import { encryptDomainTx, hubAbi } from "../../lib/chipboard/domain";
import {
  PicksTracker,
  sealOf,
  type LogEvent,
  type RoundSeal,
} from "../../lib/chipboard/seal";
import {
  sealedPicksAbi,
  type SealRecord,
} from "../../lib/chipboard/sealrecord";

const L1_RPC = "https://testnet-rpc.monad.xyz";
const HUB: Address = "0xbd9690c9218cc05b82f0dfd44268dd594cc98fd4";
const DOMAIN = 403359n;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};

async function main() {
  const logDir = arg("log-dir");
  const sealsFile = arg("seals");
  if (!logDir || !sealsFile)
    throw new Error(
      "usage: verify-seals.ts --log-dir <dir> --seals <file> [--contract 0x.. --sealer 0x..] [--offline]",
    );
  const offline = process.argv.includes("--offline");
  const contract = arg("contract");
  const sealer = arg("sealer");

  // Rebuild every locked round's seal, and each round's close time, from the log.
  const want = new Map<string, RoundSeal>();
  const closeT = new Map<string, number>();
  const tracker = new PicksTracker((r) => {
    const s = sealOf(r);
    if (s) want.set(s.round.toString(), s);
  });
  for (const f of readdirSync(logDir)
    .filter((f) => /^events-.*\.jsonl$/.test(f))
    .sort()) {
    for (const line of readFileSync(join(logDir, f), "utf8").split("\n")) {
      if (!line) continue;
      const e = JSON.parse(line) as LogEvent;
      if ((e.ev === "close" || e.ev === "void") && e.round !== undefined)
        closeT.set(String(e.round), e.t);
      tracker.push(e);
    }
  }

  const records = readFileSync(sealsFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as SealRecord);
  const l1 = createPublicClient({ transport: http(L1_RPC) });
  const domainKey = offline
    ? undefined
    : ((await l1.readContract({
        address: HUB,
        abi: hubAbi,
        functionName: "viewingKeys",
        args: [DOMAIN],
      })) as Hex);

  const bad: string[] = [];
  let ok = 0;
  let unsealed = 0;
  let minMarginMs = Infinity;
  const seen = new Set<string>();
  for (const r of records) {
    const fail = (why: string) => bad.push(`round ${r.round}: ${why}`);
    if (seen.has(r.round)) fail("sealed twice in the file");
    seen.add(r.round);
    const w = want.get(r.round);
    if (!w) {
      fail("the log has no locked round with picks for this seal");
      continue;
    }
    if (
      w.picksRoot !== r.picksRoot ||
      w.players !== r.players ||
      w.chips.toString() !== r.chips
    ) {
      fail(
        `seal does not match the log (log root ${w.picksRoot}, sealed ${r.picksRoot})`,
      );
      continue;
    }
    if (r.status === "failed") {
      unsealed++;
      continue;
    }
    if (r.status === "dry") {
      ok++;
      continue;
    }
    if (!r.rawTx || !r.ephemeral || !r.l1TxHash) {
      fail("sent seal without its transaction, secret or L1 hash");
      continue;
    }
    const tx = parseTransaction(r.rawTx);
    const call = decodeFunctionData({
      abi: sealedPicksAbi,
      data: tx.data ?? "0x",
    });
    const [round, root, players, chips] = call.args as [
      bigint,
      Hex,
      number,
      bigint,
    ];
    if (
      call.functionName !== "seal" ||
      round !== w.round ||
      root !== w.picksRoot ||
      players !== w.players ||
      chips !== w.chips
    ) {
      fail("the signed transaction seals something else");
      continue;
    }
    if (BigInt(tx.chainId ?? 0) !== DOMAIN) fail("signed for another chain");
    if (contract && (!tx.to || getAddress(tx.to) !== getAddress(contract)))
      fail(`sent to ${tx.to}, not the contract`);
    const signer = await recoverTransactionAddress({
      serializedTransaction: r.rawTx as never,
    });
    if (sealer && getAddress(signer) !== getAddress(sealer))
      fail(`signed by ${signer}, not the sealer`);
    if (!offline) {
      const payload = await encryptDomainTx(
        domainKey!,
        DOMAIN,
        r.rawTx,
        r.ephemeral,
      );
      const l1tx = await l1.getTransaction({ hash: r.l1TxHash });
      const receipt = await l1.getTransactionReceipt({ hash: r.l1TxHash });
      const hubCall = decodeFunctionData({ abi: hubAbi, data: l1tx.input });
      const [dom, ordered] = hubCall.args as [bigint, Hex];
      if (receipt.status !== "success") fail("the L1 transaction reverted");
      else if (
        !l1tx.to ||
        getAddress(l1tx.to) !== HUB ||
        hubCall.functionName !== "sequenceToDomain" ||
        dom !== DOMAIN
      )
        fail(
          "the L1 transaction is not a sequencing call to the hub for this domain",
        );
      else if (ordered.toLowerCase() !== payload.toLowerCase())
        fail("the bytes the L1 ordered are not this transaction's ciphertext");
      else {
        const block = await l1.getBlock({ blockNumber: receipt.blockNumber });
        const close = closeT.get(r.round);
        if (close === undefined) fail("the log has no close for this round");
        else {
          const margin = close - Number(block.timestamp) * 1000;
          // L1 block times are whole seconds: a block stamped in the close's own second cannot
          // be shown to precede it.
          if (margin < 1000)
            fail(`ordered ${-margin} ms after the round closed`);
          else minMarginMs = Math.min(minMarginMs, margin);
        }
      }
    }
    if (!bad.some((b) => b.startsWith(`round ${r.round}:`))) ok++;
  }
  const missing = [...want.keys()].filter((k) => !seen.has(k)).length;

  console.log(`rounds with picks in the log: ${want.size}`);
  console.log(
    `seals verified: ${ok}   unsealed (recorded as failed): ${unsealed}   not in the seals file: ${missing}`,
  );
  if (Number.isFinite(minMarginMs))
    console.log(
      `closest seal landed ${Math.round(minMarginMs / 1000)} s before its round closed`,
    );
  for (const b of bad) console.log(`BAD ${b}`);
  console.log(
    bad.length ? `VERIFY FAILED: ${bad.length} problem(s)` : "VERIFY OK",
  );
  process.exit(bad.length ? 1 : 0);
}

main().catch((e) => {
  console.error(
    "VERIFY FAILED:",
    e instanceof Error ? e.message.split("\n")[0] : e,
  );
  process.exit(1);
});

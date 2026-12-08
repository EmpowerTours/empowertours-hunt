// Sealer for Chip Board option A: follows the game server's event log and, each time a round
// locks, seals that round's picks on a Monad Domain (one encrypted transaction per round,
// ordered by the Monad L1 before the round's settle price exists).
//
//   npx tsx scripts/chipboard/seal-rounds.ts --log-dir <eventlog dir> --out <seals.jsonl>
//       dry run: computes and records each round's seal, sends nothing
//   ... --send --contract 0x<ChipBoardSealedPicks on the domain> [--max-rounds N]
//       TESTNET only: sends each seal through the hub with the testnet deployer key
//
// Sealing never blocks play: a seal that fails or comes too late is recorded as failed and the
// round stays unsealed. Prints round ids, hashes, fees and timings; never a key.

import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  formatEther,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  connectDomain,
  domainClient,
  sequence,
  type DomainTarget,
} from "../../lib/chipboard/domain";
import {
  PicksTracker,
  sealOf,
  type LogEvent,
  type RoundPicks,
} from "../../lib/chipboard/seal";
import {
  sealedPicksAbi,
  type SealRecord,
} from "../../lib/chipboard/sealrecord";

const L1_RPC = "https://testnet-rpc.monad.xyz";
const HUB: Address = "0xbd9690c9218cc05b82f0dfd44268dd594cc98fd4";
const DOMAIN = 403359n;
const DOMAIN_RPC =
  "https://domains.devnet101.com/domains/403359/ef155c146b115cade380b8432842a6d1613d08cac859e58fab1112d71b5e02e8";
const KEY_FILE = `${homedir()}/.empowertours/chipboard/testnet-deployer.json`;
// The domain charges the whole gas limit (fee = limit x DOMAIN_GAS_PRICE), so it is kept tight.
const SEAL_GAS = BigInt(process.env.SEAL_GAS ?? 150_000);
// A round closes 60 s after it locks. A seal that has not started by then proves nothing.
const TOO_LATE_MS = 45_000;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const fileFor = (dir: string, ms: number) =>
  join(dir, `events-${new Date(ms).toISOString().slice(0, 10)}.jsonl`);

async function main() {
  const logDir = arg("log-dir");
  const out = arg("out");
  if (!logDir || !out)
    throw new Error(
      "usage: seal-rounds.ts --log-dir <dir> --out <file> [--send --contract 0x..]",
    );
  const send = flag("send");
  const contract = arg("contract") as Address | undefined;
  const maxRounds = Number(arg("max-rounds") ?? 0);
  if (send && !contract) throw new Error("--send needs --contract");

  let d: DomainTarget | undefined;
  let nonce = 0;
  let refreshNonce = async () => {};
  if (send) {
    const chain = defineChain({
      id: 10143,
      name: "Monad Testnet",
      nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
      rpcUrls: { default: { http: [L1_RPC] } },
    });
    const l1 = createPublicClient({ chain, transport: http(L1_RPC) });
    if ((await l1.getChainId()) !== 10143) throw new Error("not Monad testnet");
    const account = privateKeyToAccount(
      JSON.parse(readFileSync(KEY_FILE, "utf8"))[0].private_key as Hex,
    );
    const wallet = createWalletClient({
      account,
      chain,
      transport: http(L1_RPC),
    });
    d = await connectDomain(l1 as never, wallet as never, account, HUB, DOMAIN);
    const dom = await domainClient(DOMAIN_RPC, account, DOMAIN);
    refreshNonce = async () => {
      nonce = await dom.getTransactionCount({ address: account.address });
    };
    await refreshNonce();
    console.log(
      `sealing as ${account.address} -> ${contract}, ${formatEther(SEAL_GAS * d.gasPrice)} MON per round`,
    );
  } else {
    console.log("dry run: nothing is sent");
  }

  const record = (r: SealRecord) =>
    appendFileSync(out, JSON.stringify(r) + "\n", { mode: 0o600 });
  let sealed = 0;
  let stop = false;
  const queue: Array<{ r: RoundPicks; lockT: number; seenAt: number }> = [];
  let lastLockT = 0;
  const tracker = new PicksTracker((r) =>
    queue.push({ r, lockT: lastLockT, seenAt: Date.now() }),
  );

  const work = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const s = sealOf(job.r);
      if (!s) continue; // nobody played the round
      const base = {
        round: s.round.toString(),
        picksRoot: s.picksRoot,
        players: s.players,
        chips: s.chips.toString(),
        lockT: job.lockT,
      };
      if (!d) {
        record({ ...base, status: "dry" });
        console.log(
          `round ${s.round}: ${s.players} players, ${s.chips} chips, root ${s.picksRoot} (dry)`,
        );
      } else if (Date.now() - job.lockT > TOO_LATE_MS) {
        record({
          ...base,
          status: "failed",
          error: "too late: the round was about to close",
        });
        console.log(`round ${s.round}: UNSEALED (too late)`);
      } else {
        try {
          const data = encodeFunctionData({
            abi: sealedPicksAbi,
            functionName: "seal",
            args: [s.round, s.picksRoot, s.players, s.chips],
          });
          const q = await sequence(d, {
            to: contract,
            data,
            gas: SEAL_GAS,
            nonce,
          });
          nonce++;
          const latencyMs = Date.now() - job.seenAt;
          record({
            ...base,
            status: "sent",
            rawTx: q.rawTx,
            ephemeral: q.ephemeral,
            l1TxHash: q.l1TxHash,
            domainTxHash: q.domainTxHash,
            l1Block: q.l1Block.toString(),
            l1Time: q.l1Time.toString(),
            feeWei: q.fee.toString(),
            latencyMs,
          });
          console.log(
            `round ${s.round}: sealed in L1 block ${q.l1Block} after ${latencyMs} ms (${s.players} players)`,
          );
        } catch (e) {
          const error =
            e instanceof Error ? e.message.split("\n")[0] : String(e);
          record({ ...base, status: "failed", error });
          console.log(`round ${s.round}: UNSEALED (${error})`);
          await refreshNonce().catch(() => {});
        }
      }
      if (maxRounds && ++sealed >= maxRounds) {
        stop = true;
        return;
      }
    }
  };

  // Follow the log: one file per UTC day, appended line by line.
  let path = fileFor(logDir, Date.now());
  let pos = existsSync(path) && !flag("from-start") ? statSync(path).size : 0;
  let tail = "";
  process.on("SIGINT", () => (stop = true));
  process.on("SIGTERM", () => (stop = true));
  while (!stop) {
    const today = fileFor(logDir, Date.now());
    if (today !== path && existsSync(today)) {
      path = today;
      pos = 0;
      tail = "";
    }
    if (existsSync(path)) {
      const size = statSync(path).size;
      if (size > pos) {
        const buf = Buffer.alloc(size - pos);
        const fd = openSync(path, "r");
        readSync(fd, buf, 0, buf.length, pos);
        closeSync(fd);
        pos = size;
        const lines = (tail + buf.toString("utf8")).split("\n");
        tail = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const e = JSON.parse(line) as LogEvent;
          if (e.ev === "lock") lastLockT = e.t;
          tracker.push(e);
        }
        await work();
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log("sealer stopped");
}

main().catch((e) => {
  console.error(
    "SEALER FAILED:",
    e instanceof Error ? e.message.split("\n")[0] : e,
  );
  process.exit(1);
});

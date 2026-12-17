// Smoke test of the Monad Domains path on TESTNET: sequences one empty transaction (to self,
// no contract involved) to the public test domain and waits for the domain to execute it.
// Proves the encryption, the sequencing fee and the domain RPC token before anything is built
// on top. Prints hashes, the fee and timings; never a key.
//
//   npx tsx scripts/chipboard/domain-smoke.ts

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  connectDomain,
  domainClient,
  sequence,
} from "../../lib/chipboard/domain";

const L1_RPC = "https://testnet-rpc.monad.xyz";
const HUB = "0xbd9690c9218cc05b82f0dfd44268dd594cc98fd4";
const DOMAIN = 403359n;
const DOMAIN_RPC =
  "https://domains.devnet101.com/domains/403359/ef155c146b115cade380b8432842a6d1613d08cac859e58fab1112d71b5e02e8";
const KEY_FILE = `${homedir()}/.empowertours/chipboard/testnet-deployer.json`;

const monadTestnet = defineChain({
  id: 10143,
  name: "Monad Testnet",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [L1_RPC] } },
});

async function main() {
  const l1 = createPublicClient({
    chain: monadTestnet,
    transport: http(L1_RPC),
  });
  if ((await l1.getChainId()) !== 10143) throw new Error("not Monad testnet");
  const account = privateKeyToAccount(
    JSON.parse(readFileSync(KEY_FILE, "utf8"))[0].private_key as Hex,
  );
  const wallet = createWalletClient({
    account,
    chain: monadTestnet,
    transport: http(L1_RPC),
  });
  const d = await connectDomain(
    l1 as never,
    wallet as never,
    account,
    HUB,
    DOMAIN,
  );
  const dom = await domainClient(DOMAIN_RPC, account, DOMAIN);
  console.log(`domain chain id from its RPC: ${await dom.getChainId()}`);
  const nonce = await dom.getTransactionCount({ address: account.address });
  console.log(`sender ${account.address}, domain nonce ${nonce}`);

  const t0 = Date.now();
  // A bare 21,000 is included but fails: the domain's per-call access check needs gas too.
  const s = await sequence(d, { to: account.address, gas: 100_000n, nonce });
  console.log(
    `sequenced on L1 in ${Date.now() - t0} ms: block ${s.l1Block}, fee ${formatEther(s.fee)} MON`,
  );
  console.log(`  L1 tx     ${s.l1TxHash}`);
  console.log(`  domain tx ${s.domainTxHash}`);

  for (let i = 0; i < 60; i++) {
    const r = await dom
      .getTransactionReceipt({ hash: s.domainTxHash })
      .catch(() => null);
    if (r) {
      // Blocks are served to the domain's operators only, so the receipt is all we read.
      console.log(
        `executed on the domain after ${Date.now() - t0} ms: status ${r.status}, domain block ${r.blockNumber}, L1 block time ${s.l1Time}, gas used ${r.gasUsed}`,
      );
      console.log(
        r.status === "success"
          ? "SMOKE OK"
          : "SMOKE FAILED: domain tx did not succeed",
      );
      process.exit(r.status === "success" ? 0 : 1);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error("domain never showed the transaction (60 s)");
}

main().catch((e) => {
  console.error(
    "SMOKE FAILED:",
    e instanceof Error ? e.message.split("\n")[0] : e,
  );
  process.exit(1);
});

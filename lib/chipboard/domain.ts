// Client for a Monad Domain (github.com/category-labs/monad-domains, testnet branch): a private
// execution environment whose transactions the Monad L1 orders as ciphertext.
//
// A domain has no mempool. A transaction is an ordinary EIP-1559 transaction signed with the
// domain's chain id, HPKE-encrypted to the domain's public key and handed to
// DomainHub.sequenceToDomain on the L1 with a fee of gas x DOMAIN_GAS_PRICE. Written from the
// protocol document (PROTOCOL.md); wire formats below are the protocol's, not ours.

import {
  Aes128Gcm,
  CipherSuite,
  DhkemX25519HkdfSha256,
  HkdfSha256,
} from "@hpke/core";
import {
  bytesToHex,
  createPublicClient,
  encodeAbiParameters,
  hexToBytes,
  http,
  keccak256,
  parseAbi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";

export const hubAbi = parseAbi([
  "function DOMAIN_GAS_PRICE() view returns (uint256)",
  "function minSequencingFee(uint256 payloadLength) pure returns (uint256)",
  "function sequenceToDomain(uint64 domainChainId, bytes rlpTx) payable",
  "function viewingKeys(uint64 domainChainId) view returns (bytes)",
  "function isDomainRegistered(uint64 domainChainId) view returns (bool)",
]);

const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes128Gcm(),
});

/**
 * HPKE Base mode, empty info. Output: enc[32] || AEAD(0x01 || rawTransaction), with associated
 * data abi.encode("monad-transaction-encryption-v1", uint64 domainChainId).
 *
 * `ephemeral` is the 32-byte secret the one-time sender key is derived from. Pass a FRESH
 * random value per message and keep it: publishing it later (with the raw transaction) lets
 * anyone re-run this function and match the ciphertext the L1 ordered, without the domain's
 * secret key. Reusing one across messages would break their confidentiality.
 */
export async function encryptDomainTx(
  domainKey: Hex,
  domainChainId: bigint,
  rawTx: Hex,
  ephemeral: Hex,
): Promise<Hex> {
  const ekm = hexToBytes(ephemeral);
  if (ekm.length !== 32) throw new Error("ephemeral secret must be 32 bytes");
  const key = hexToBytes(domainKey);
  if (key.length !== 32) throw new Error("domain public key must be 32 bytes");
  const recipientPublicKey = await suite.kem.deserializePublicKey(
    key.buffer as ArrayBuffer,
  );
  const tx = hexToBytes(rawTx);
  const framed = new Uint8Array(tx.length + 1);
  framed[0] = 0x01;
  framed.set(tx, 1);
  const aad = hexToBytes(
    encodeAbiParameters(
      [{ type: "string" }, { type: "uint64" }],
      ["monad-transaction-encryption-v1", domainChainId],
    ),
  );
  const { enc, ct } = await suite.seal(
    { recipientPublicKey, ekm: ekm.buffer as ArrayBuffer },
    framed.buffer as ArrayBuffer,
    aad.buffer as ArrayBuffer,
  );
  const out = new Uint8Array(enc.byteLength + ct.byteLength);
  out.set(new Uint8Array(enc), 0);
  out.set(new Uint8Array(ct), enc.byteLength);
  return bytesToHex(out);
}

/** The token an account presents to a domain RPC: "<chainId>.<EIP-712 signature>". */
export async function domainAccessToken(
  account: Account,
  domainChainId: bigint,
): Promise<string> {
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  const signature = await account.signTypedData({
    domain: {
      name: "Monad Domain RPC",
      version: "1",
      chainId: Number(domainChainId),
    },
    types: { DomainAccessToken: [{ name: "chainId", type: "uint64" }] },
    primaryType: "DomainAccessToken",
    message: { chainId: domainChainId },
  });
  return `${domainChainId}.${signature}`;
}

/** A client of the domain RPC, which serves an account only its own data. */
export async function domainClient(
  rpcUrl: string,
  account: Account,
  domainChainId: bigint,
): Promise<PublicClient> {
  const token = await domainAccessToken(account, domainChainId);
  return createPublicClient({
    transport: http(rpcUrl, {
      fetchOptions: { headers: { "X-Authorization-Token": token } },
    }),
  });
}

export interface DomainTarget {
  l1: PublicClient;
  wallet: WalletClient; // L1 wallet of `account`; pays the sequencing fee
  account: Account;
  hub: Address;
  domainChainId: bigint;
  domainKey: Hex;
  gasPrice: bigint; // the hub's DOMAIN_GAS_PRICE
}

export async function connectDomain(
  l1: PublicClient,
  wallet: WalletClient,
  account: Account,
  hub: Address,
  domainChainId: bigint,
): Promise<DomainTarget> {
  const read = (
    functionName: "DOMAIN_GAS_PRICE" | "viewingKeys" | "isDomainRegistered",
    args: unknown[] = [],
  ) =>
    l1.readContract({
      address: hub,
      abi: hubAbi,
      functionName,
      args,
    } as never) as Promise<unknown>;
  if (!(await read("isDomainRegistered", [domainChainId])))
    throw new Error(`domain ${domainChainId} is not registered`);
  const domainKey = (await read("viewingKeys", [domainChainId])) as Hex;
  if (hexToBytes(domainKey).length !== 32)
    throw new Error("domain has no public key on the hub");
  const gasPrice = (await read("DOMAIN_GAS_PRICE")) as bigint;
  return { l1, wallet, account, hub, domainChainId, domainKey, gasPrice };
}

export interface Sequenced {
  l1TxHash: Hex;
  domainTxHash: Hex;
  /** The signed domain transaction, and the secret its ciphertext can be rebuilt from. */
  rawTx: Hex;
  ephemeral: Hex;
  /** What the L1 ordered: sequenceToDomain's `rlpTx` argument. */
  payload: Hex;
  fee: bigint;
  l1Block: bigint;
  l1Time: bigint;
}

/**
 * Signs one domain transaction, encrypts it and sequences it through the hub. Resolves once
 * the L1 has included it; the domain executes it in the domain block of that L1 block.
 */
export async function sequence(
  d: DomainTarget,
  tx: { to?: Address; data?: Hex; gas: bigint; nonce: number },
): Promise<Sequenced> {
  if (!d.account.signTransaction)
    throw new Error("account cannot sign transactions");
  const raw = await d.account.signTransaction({
    type: "eip1559",
    chainId: Number(d.domainChainId),
    nonce: tx.nonce,
    to: tx.to,
    data: tx.data ?? "0x",
    value: 0n,
    gas: tx.gas,
    maxFeePerGas: d.gasPrice,
    maxPriorityFeePerGas: 0n,
  });
  const ephemeral = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const payload = await encryptDomainTx(
    d.domainKey,
    d.domainChainId,
    raw,
    ephemeral,
  );
  const min = (await d.l1.readContract({
    address: d.hub,
    abi: hubAbi,
    functionName: "minSequencingFee",
    args: [BigInt((payload.length - 2) / 2)],
  })) as bigint;
  const bought = tx.gas * d.gasPrice;
  const fee = bought > min ? bought : min;
  const req = {
    address: d.hub,
    abi: hubAbi,
    functionName: "sequenceToDomain",
    args: [d.domainChainId, payload],
    value: fee,
    account: d.account,
  } as never;
  // The first input of an L1 block or checkpoint period costs more than an estimate against
  // the latest block shows.
  const gas = (await d.l1.estimateContractGas(req)) + 100_000n;
  const l1TxHash = await d.wallet.writeContract({
    ...(req as object),
    gas,
  } as never);
  const receipt = await d.l1.waitForTransactionReceipt({ hash: l1TxHash });
  if (receipt.status !== "success")
    throw new Error(`sequenceToDomain reverted: ${l1TxHash}`);
  const block = await d.l1.getBlock({ blockNumber: receipt.blockNumber });
  return {
    l1TxHash,
    domainTxHash: keccak256(raw),
    rawTx: raw,
    ephemeral,
    payload,
    fee,
    l1Block: receipt.blockNumber,
    l1Time: block.timestamp,
  };
}

import { describe, expect, it } from "vitest";
import {
  Aes128Gcm,
  CipherSuite,
  DhkemX25519HkdfSha256,
  HkdfSha256,
} from "@hpke/core";
import { bytesToHex, encodeAbiParameters, hexToBytes, type Hex } from "viem";
import { encryptDomainTx } from "./domain";

const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes128Gcm(),
});
const E1 = `0x${"11".repeat(32)}` as Hex;
const E2 = `0x${"22".repeat(32)}` as Hex;
const RAW =
  "0x02f86a83062a9f8080850ba43b740082520894e602764385d1f297d4268b559be77e8b3a0edf338080c0" as Hex;

describe("domain transaction encryption", () => {
  it("opens with the domain key to 0x01 || rawTx, bound to the domain id", async () => {
    const kp = await suite.kem.generateKeyPair();
    const pub = bytesToHex(
      new Uint8Array(await suite.kem.serializePublicKey(kp.publicKey)),
    );
    const ct = hexToBytes(await encryptDomainTx(pub, 403359n, RAW, E1));
    const aad = (id: bigint) =>
      hexToBytes(
        encodeAbiParameters(
          [{ type: "string" }, { type: "uint64" }],
          ["monad-transaction-encryption-v1", id],
        ),
      );
    const open = (id: bigint) =>
      suite.open(
        {
          recipientKey: kp.privateKey,
          enc: ct.slice(0, 32).buffer as ArrayBuffer,
        },
        ct.slice(32).buffer as ArrayBuffer,
        aad(id).buffer as ArrayBuffer,
      );
    const pt = new Uint8Array(await open(403359n));
    expect(pt[0]).toBe(1);
    expect(bytesToHex(pt.slice(1))).toBe(RAW);
    await expect(open(403360n)).rejects.toThrow();
  });

  it("is reproducible from the ephemeral secret, and differs with another", async () => {
    const kp = await suite.kem.generateKeyPair();
    const pub = bytesToHex(
      new Uint8Array(await suite.kem.serializePublicKey(kp.publicKey)),
    );
    const a = await encryptDomainTx(pub, 403359n, RAW, E1);
    expect(await encryptDomainTx(pub, 403359n, RAW, E1)).toBe(a);
    expect(await encryptDomainTx(pub, 403359n, RAW, E2)).not.toBe(a);
  });

  it("rejects a short key or secret", async () => {
    await expect(encryptDomainTx("0x1234", 1n, RAW, E1)).rejects.toThrow();
    await expect(
      encryptDomainTx(`0x${"01".repeat(32)}`, 1n, RAW, "0x12"),
    ).rejects.toThrow();
  });
});

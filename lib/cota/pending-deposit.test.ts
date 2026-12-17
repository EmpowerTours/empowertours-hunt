import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPending,
  pendingKey,
  readPending,
  usablePending,
  writePending,
  type PendingDeposit,
} from "./pending-deposit";

const A = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395";
const B = "0x1111111111111111111111111111111111111111";
const rec = (over: Partial<PendingDeposit> = {}): PendingDeposit => ({
  v: 1,
  swapTxHash: "0xabc",
  perplAusd6: "10147642",
  savingsAusd6: "1127515",
  createdAt: 1,
  ...over,
});

function fakeStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as never;
}

describe("pending deposit record", () => {
  beforeEach(() => {
    clearPending(A);
    clearPending(B);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips through localStorage, per wallet", () => {
    const st = fakeStorage();
    vi.stubGlobal("localStorage", st);
    writePending(A, rec());
    expect(readPending(A)).toEqual(rec());
    expect(readPending(B)).toBeNull();
    expect(st.data.has(pendingKey(A))).toBe(true);
    // The address is case-insensitive.
    expect(readPending(A.toLowerCase())).toEqual(rec());
  });

  it("clear removes it everywhere", () => {
    const st = fakeStorage();
    vi.stubGlobal("localStorage", st);
    writePending(A, rec());
    clearPending(A);
    expect(readPending(A)).toBeNull();
    expect(st.data.size).toBe(0);
  });

  it("survives a browser that refuses storage, in this tab", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    writePending(A, rec());
    expect(readPending(A)).toEqual(rec());
    clearPending(A);
    expect(readPending(A)).toBeNull();
  });

  it("works with no localStorage at all (server render, tests)", () => {
    writePending(A, rec());
    expect(readPending(A)).toEqual(rec());
  });

  it("ignores corrupt or foreign JSON under the key", () => {
    const st = fakeStorage();
    vi.stubGlobal("localStorage", st);
    st.setItem(pendingKey(A), "{not json");
    expect(readPending(A)).toBeNull();
    st.setItem(pendingKey(A), JSON.stringify({ v: 2 }));
    expect(readPending(A)).toBeNull();
    st.setItem(pendingKey(A), JSON.stringify(rec({ perplAusd6: "0" })));
    expect(readPending(A)).toBeNull();
    st.setItem(pendingKey(A), JSON.stringify(rec({ perplAusd6: "-5" })));
    expect(readPending(A)).toBeNull();
  });
});

describe("usablePending", () => {
  it("is the record while the wallet still holds that much AUSD", () => {
    expect(usablePending(rec(), 10_147_642n)).toEqual(rec());
    expect(usablePending(rec(), 500_000_000n)).toEqual(rec());
  });
  it("is nothing when the wallet holds less: that AUSD went elsewhere", () => {
    expect(usablePending(rec(), 10_147_641n)).toBeNull();
    expect(usablePending(rec(), 0n)).toBeNull();
  });
  it("is nothing for no record", () => {
    expect(usablePending(null, 1n)).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// The desk quotes for anyone but accepts only some wallets ("address cap",
// "not allowed"). 2026-12-07: it quoted more than the pool, refused the wallet,
// and the swap ran on the pool for less. Only routes the wallet can run count.
const sim = vi.fn();
const deskQuote = { v: 12_000_000n };
vi.mock("./swap", () => ({
  SWAP_ADDRESS: "0x273b43e8E69E8c252e8470e9BB3C577331Ec52DE",
  SWAP_ABI: [],
  minOut: (q: bigint) => (q * 99n) / 100n,
  swapMonToAusdViaDesk: vi.fn(),
  publicClient: () => ({
    readContract: async (a: { functionName: string }) =>
      a.functionName === "quote" ? deskQuote.v : 1_000_000_000n,
    simulateContract: sim,
  }),
}));
const v4 = { v: 11_400_000n as bigint | null };
vi.mock("./uniswap-v4", () => ({
  quoteMonToAusdV4: async () => {
    if (v4.v === null) throw new Error("no pool");
    return v4.v;
  },
  swapMonToAusdViaV4: vi.fn(),
}));

import { quoteExecutableRoutes } from "./ausd-route";

const OWNER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;

describe("quoteExecutableRoutes", () => {
  beforeEach(() => {
    sim.mockReset();
    deskQuote.v = 12_000_000n;
    v4.v = 11_400_000n;
  });

  it("keeps the desk when it would win and accepts this wallet", async () => {
    sim.mockResolvedValue({});
    const q = await quoteExecutableRoutes(OWNER, 1n);
    expect(q.desk).toBe(12_000_000n);
    expect(sim).toHaveBeenCalledOnce();
  });

  it("drops the desk when it would win but refuses this wallet", async () => {
    sim.mockRejectedValue(new Error("address cap"));
    const q = await quoteExecutableRoutes(OWNER, 1n);
    expect(q.desk).toBeNull();
    expect(q.v4).toBe(11_400_000n);
  });

  it("does not bother simulating when the pool already pays at least as much", async () => {
    deskQuote.v = 11_000_000n;
    const q = await quoteExecutableRoutes(OWNER, 1n);
    expect(sim).not.toHaveBeenCalled();
    expect(q.v4).toBe(11_400_000n);
  });

  it("leaves a missing pool quote alone and still checks the desk", async () => {
    v4.v = null;
    sim.mockRejectedValue(new Error("not allowed"));
    const q = await quoteExecutableRoutes(OWNER, 1n);
    expect(q.v4).toBeNull();
    expect(q.desk).toBeNull();
  });
});

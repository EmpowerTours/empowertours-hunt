import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import {
  AAVE_POOL,
  earned,
  formatSaved,
  formatSavedNearest,
  isSaveAsset,
  ledgerKey,
  nextLedger,
  ratePercent,
  save,
  SAVE_ASSETS,
  SaveNotSent,
  takeOut,
  yearlyEarnings,
  type SaveClients,
} from "./aave";

// The rate read from Aave on Monad on 2026-12-21.
const AUSD_RATE = 14788019464124117192244682n;

describe("rate arithmetic", () => {
  it("turns Aave's ray into a yearly percentage", () => {
    expect(ratePercent(AUSD_RATE)).toBe(1.4788);
    expect(ratePercent(0n)).toBe(0);
  });
  it("works out a year's interest in token units", () => {
    // 20 AUSD at 1.4788% is about 0.2957 AUSD.
    expect(yearlyEarnings(20_000_000n, AUSD_RATE)).toBe(295_760n);
  });
  it("formats 6-decimal amounts, rounding down", () => {
    expect(formatSaved(20_004_199n)).toBe("20.00");
    expect(formatSaved(20_004_199n, 4)).toBe("20.0041");
    expect(formatSaved(999_999n)).toBe("0.99");
    expect(formatSaved(5n, 0)).toBe("0");
  });
  it("shows the headline to the nearest cent", () => {
    expect(formatSavedNearest(4_999_999n)).toBe("5.00");
    expect(formatSavedNearest(9_999_999n)).toBe("10.00");
    expect(formatSavedNearest(5_004_999n)).toBe("5.00");
    expect(formatSavedNearest(5_005_000n)).toBe("5.01");
    expect(formatSavedNearest(0n)).toBe("0.00");
  });
  it("knows its tokens", () => {
    expect(isSaveAsset("AUSD")).toBe(true);
    expect(isSaveAsset("USDC")).toBe(true);
    for (const x of ["MON", "", null, "toString"])
      expect(isSaveAsset(x)).toBe(false);
  });
});

describe("the on-device ledger", () => {
  it("adds deposits, keeps the first date, and reports interest", () => {
    const a = nextLedger(null, 20_000_000n, false, 1000);
    expect(a).toEqual({ net: "20000000", since: 1000 });
    const b = nextLedger(a, 5_000_000n, false, 2000);
    expect(b).toEqual({ net: "25000000", since: 1000 });
    expect(earned(25_004_100n, b)).toBe(4_100n);
  });
  it("forgets itself when emptied or taken below zero", () => {
    const a = nextLedger(null, 20_000_000n, false, 1000);
    expect(nextLedger(a, -20_000_000n)).toBeNull();
    expect(nextLedger(a, -25_000_000n)).toBeNull();
    expect(nextLedger(a, -1n, true)).toBeNull();
  });
  it("says nothing when it cannot know", () => {
    expect(earned(10n, null)).toBeNull();
    expect(earned(10n, { net: "20", since: 0 })).toBeNull();
  });
  it("keys by wallet and token", () => {
    expect(ledgerKey("0xABC", "USDC")).toBe("cota.save.v1:0xabc:USDC");
  });
});

// ---------------------------------------------------------------------------
// save() and takeOut() against fakes: what is sent, and what is never sent.

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);

interface World {
  wallet: bigint;
  saved: bigint;
  allowance: bigint;
  active?: boolean;
  frozen?: boolean;
  paused?: boolean;
  simulateFails?: boolean;
}

function fake(world: World) {
  const sent: { functionName: string; args: readonly unknown[] }[] = [];
  const clients: SaveClients = {
    pub: {
      readContract: (async (a: { address: string; functionName: string }) => {
        if (a.functionName === "balanceOf")
          return a.address === SAVE_ASSETS.AUSD.aToken
            ? world.saved
            : world.wallet;
        if (a.functionName === "allowance") return world.allowance;
        if (a.functionName === "getReserveData")
          return [0n, 0n, 0n, 0n, 0n, AUSD_RATE, 0n, 0n, 0n, 0n, 0n, 0];
        if (a.functionName === "getReserveConfigurationData")
          return [
            6n,
            0n,
            0n,
            0n,
            0n,
            true,
            true,
            false,
            world.active ?? true,
            world.frozen ?? false,
          ];
        if (a.functionName === "getPaused") return world.paused ?? false;
        throw new Error(`unexpected read ${a.functionName}`);
      }) as never,
      simulateContract: (async () => {
        if (world.simulateFails) throw new Error("execution reverted");
        return {};
      }) as never,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    },
    wallet: {
      writeContract: (async (a: {
        functionName: string;
        args: readonly unknown[];
      }) => {
        sent.push({ functionName: a.functionName, args: a.args });
        return `0x${String(sent.length).padStart(64, "0")}` as Hex;
      }) as never,
    },
  };
  return { clients, sent };
}

describe("save", () => {
  it("approves exactly the amount, then supplies it for the wallet itself", async () => {
    const { clients, sent } = fake({
      wallet: 25_000_000n,
      saved: 0n,
      allowance: 0n,
    });
    const r = await save(account, "AUSD", 20_000_000n, clients);
    expect(r.amount).toBe(20_000_000n);
    expect(sent).toEqual([
      { functionName: "approve", args: [AAVE_POOL, 20_000_000n] },
      {
        functionName: "supply",
        args: [SAVE_ASSETS.AUSD.token, 20_000_000n, account.address, 0],
      },
    ]);
  });
  it("skips the approval when one is already there, and caps at the wallet", async () => {
    const { clients, sent } = fake({
      wallet: 7_000_000n,
      saved: 0n,
      allowance: 50_000_000n,
    });
    const r = await save(account, "AUSD", 20_000_000n, clients);
    expect(r.approveTx).toBeNull();
    expect(r.amount).toBe(7_000_000n);
    expect(sent.map((s) => s.functionName)).toEqual(["supply"]);
  });
  it("sends nothing with an empty wallet, a closed market, or a failed simulation", async () => {
    for (const world of [
      { wallet: 0n, saved: 0n, allowance: 0n },
      { wallet: 9n, saved: 0n, allowance: 0n, frozen: true },
      { wallet: 9n, saved: 0n, allowance: 0n, paused: true },
      { wallet: 9n, saved: 0n, allowance: 0n, active: false },
    ]) {
      const { clients, sent } = fake(world);
      await expect(save(account, "AUSD", 5n, clients)).rejects.toBeInstanceOf(
        SaveNotSent,
      );
      expect(sent).toEqual([]);
    }
    const { clients, sent } = fake({
      wallet: 9n,
      saved: 0n,
      allowance: 9n,
      simulateFails: true,
    });
    await expect(save(account, "AUSD", 5n, clients)).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});

describe("takeOut", () => {
  it("takes part out as the exact amount", async () => {
    const { clients, sent } = fake({
      wallet: 0n,
      saved: 20_004_100n,
      allowance: 0n,
    });
    const r = await takeOut(account, "AUSD", 5_000_000n, clients);
    expect(r.all).toBe(false);
    expect(sent[0].args).toEqual([
      SAVE_ASSETS.AUSD.token,
      5_000_000n,
      account.address,
    ]);
  });
  it("takes everything out with Aave's all-of-it amount", async () => {
    const { clients, sent } = fake({
      wallet: 0n,
      saved: 20_004_100n,
      allowance: 0n,
    });
    const r = await takeOut(account, "AUSD", 20_004_100n, clients);
    expect(r.all).toBe(true);
    expect(sent[0].args[1]).toBe(2n ** 256n - 1n);
    expect(sent[0].args[2]).toBe(account.address);
  });
  it("still lets money out of a frozen market, but not a paused one", async () => {
    const frozen = fake({ wallet: 0n, saved: 5n, allowance: 0n, frozen: true });
    await takeOut(account, "AUSD", 5n, frozen.clients);
    expect(frozen.sent).toHaveLength(1);
    const paused = fake({ wallet: 0n, saved: 5n, allowance: 0n, paused: true });
    await expect(
      takeOut(account, "AUSD", 5n, paused.clients),
    ).rejects.toBeInstanceOf(SaveNotSent);
    expect(paused.sent).toEqual([]);
  });
  it("sends nothing when nothing is saved or no amount is given", async () => {
    for (const [saved, ask] of [
      [0n, 5n],
      [5n, 0n],
    ] as const) {
      const { clients, sent } = fake({ wallet: 0n, saved, allowance: 0n });
      await expect(
        takeOut(account, "AUSD", ask, clients),
      ).rejects.toBeInstanceOf(SaveNotSent);
      expect(sent).toEqual([]);
    }
  });
});

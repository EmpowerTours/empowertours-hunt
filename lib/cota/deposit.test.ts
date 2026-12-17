import { describe, expect, it } from "vitest";
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
} from "viem";
import { runPlan } from "./oneclick-run";
import {
  AUSD_ADDRESS,
  DepositNotSent,
  MIN_DEPOSIT_6DP,
  PERPL_ABI,
  PERPL_EXCHANGE_ADDRESS,
  explainDepositError,
  fundPerpl,
  readPerplAccountId,
  revertName,
  type FundClients,
} from "./deposit";

const OWNER = "0xE2ab465839E409C80D1CA4bB4508feA7Eb808395" as const;
const account = { address: OWNER } as never;

// Revert data read off the live exchange on 2026-12-07 with an eth_call of
// createAccount(12078927) from OWNER (a wallet that already had account 5273).
const ACCOUNT_EXISTS_DATA =
  "0x646095e8000000000000000000000000e2ab465839e409c80d1ca4bb4508fea7eb808395" +
  "0000000000000000000000000000000000000000000000000000000000001499";
// ...and depositCollateral(12078927) with 11.519903 AUSD held.
const INSUFFICIENT_BALANCE_DATA =
  "0xe450d38c000000000000000000000000e2ab465839e409c80d1ca4bb4508fea7eb808395" +
  "0000000000000000000000000000000000000000000000000000000000afc79f" +
  "0000000000000000000000000000000000000000000000000000000000b84f4f";

describe("Perpl ABI", () => {
  it("encodes the selectors the exchange dispatches", () => {
    const sel = (functionName: "createAccount" | "depositCollateral") =>
      encodeFunctionData({ abi: PERPL_ABI, functionName, args: [1n] }).slice(
        0,
        10,
      );
    // From perpl-sdk's generated bindings.
    expect(sel("createAccount")).toBe("0xcab13915");
    expect(sel("depositCollateral")).toBe("0xbad4a01f");
  });

  it("names the revert that used to print as an unknown signature", () => {
    const e = decodeErrorResult({
      abi: PERPL_ABI,
      data: ACCOUNT_EXISTS_DATA as Hex,
    });
    expect(e.errorName).toBe("AccountExists");
    expect(e.args).toEqual([OWNER, 5273n]);
  });

  it("names the token's short-balance revert bubbling out of the exchange", () => {
    const e = decodeErrorResult({
      abi: PERPL_ABI,
      data: INSUFFICIENT_BALANCE_DATA as Hex,
    });
    expect(e.errorName).toBe("ERC20InsufficientBalance");
    expect(e.args?.[1]).toBe(11_519_903n);
    expect(e.args?.[2]).toBe(12_078_927n);
  });

  it("decodes AccountDoesNotExist", () => {
    const data = ("0x03a0e277" +
      encodeAbiParameters([{ type: "address" }], [OWNER]).slice(2)) as Hex;
    expect(decodeErrorResult({ abi: PERPL_ABI, data }).errorName).toBe(
      "AccountDoesNotExist",
    );
  });
});

// A viem-shaped revert, built the way viem builds one.
function revert(errorName: string): Error {
  const inner = Object.create(ContractFunctionRevertedError.prototype);
  inner.data = { errorName, args: [] };
  inner.name = "ContractFunctionRevertedError";
  inner.message = "reverted";
  const outer = Object.create(BaseError.prototype);
  outer.message = "The contract function reverted";
  outer.cause = inner;
  outer.walk = (fn: (e: unknown) => boolean) => (fn(inner) ? inner : null);
  return outer;
}

interface Fake {
  clients: FundClients;
  writes: { functionName: string; args: bigint[] }[];
  sims: string[];
}

function fake(o: {
  balance: bigint;
  allowance?: bigint;
  accountId?: bigint | null;
  accountErr?: Error;
  simFail?: Record<string, Error>;
}): Fake {
  const writes: Fake["writes"] = [];
  const sims: string[] = [];
  const clients: FundClients = {
    pub: {
      readContract: (async (a: { functionName: string }): Promise<unknown> => {
        if (a.functionName === "balanceOf") return o.balance;
        if (a.functionName === "allowance") return o.allowance ?? 0n;
        if (a.functionName === "getAccountByAddr") {
          if (o.accountErr) throw o.accountErr;
          if (o.accountId == null) throw revert("AccountDoesNotExist");
          return { accountId: o.accountId };
        }
        throw new Error("unexpected read " + a.functionName);
      }) as never,
      simulateContract: (async (a: { functionName: string }) => {
        sims.push(a.functionName);
        const f = o.simFail?.[a.functionName];
        if (f) throw f;
        return {};
      }) as never,
      waitForTransactionReceipt: async () => ({ status: "success" }),
    },
    wallet: {
      writeContract: (async (a: { functionName: string; args: bigint[] }) => {
        writes.push({ functionName: a.functionName, args: a.args as bigint[] });
        return ("0x" + String(writes.length).padStart(64, "0")) as Hex;
      }) as never,
    },
  };
  return { clients, writes, sims };
}

describe("fundPerpl — new account", () => {
  it("approves, then createAccount", async () => {
    const f = fake({ balance: 20_000_000n, accountId: null });
    const r = await fundPerpl(account, 12_078_927n, f.clients);
    expect(r.action).toBe("create");
    expect(f.writes.map((w) => w.functionName)).toEqual([
      "approve",
      "createAccount",
    ]);
    expect(f.writes[1].args).toEqual([12_078_927n]);
    expect(f.sims).toEqual(["createAccount"]);
  });

  it("skips the approval when the allowance already covers it", async () => {
    const f = fake({
      balance: 20_000_000n,
      allowance: 12_078_927n,
      accountId: null,
    });
    const r = await fundPerpl(account, 12_078_927n, f.clients);
    expect(r.approveTx).toBeNull();
    expect(f.writes.map((w) => w.functionName)).toEqual(["createAccount"]);
  });

  it("refuses before approving when the wallet cannot cover the 10 AUSD minimum", async () => {
    const f = fake({ balance: MIN_DEPOSIT_6DP - 1n, accountId: null });
    const err = await fundPerpl(account, 12_078_927n, f.clients).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(DepositNotSent);
    expect(err.nothingSent).toBe(true);
    expect(f.writes).toEqual([]);
  });
});

describe("fundPerpl — existing account (the 2026-12-07 failure)", () => {
  it("deposits into the account instead of calling createAccount", async () => {
    const f = fake({
      balance: 20_000_000n,
      allowance: 12_078_927n,
      accountId: 5273n,
      // What the live exchange does if createAccount is ever simulated.
      simFail: { createAccount: revert("AccountExists") },
    });
    const r = await fundPerpl(account, 12_078_927n, f.clients);
    expect(r.action).toBe("deposit");
    expect(f.sims).toEqual(["depositCollateral"]);
    expect(f.writes.map((w) => w.functionName)).toEqual(["depositCollateral"]);
  });

  it("caps the deposit at the wallet's AUSD when the swap landed short", async () => {
    // Real numbers: asked for 12.078927, the wallet held 11.519903.
    const f = fake({
      balance: 11_519_903n,
      allowance: 12_078_927n,
      accountId: 5273n,
    });
    const r = await fundPerpl(account, 12_078_927n, f.clients);
    expect(r.amount6dp).toBe(11_519_903n);
    expect(r.requested6dp).toBe(12_078_927n);
    expect(f.writes).toEqual([
      { functionName: "depositCollateral", args: [11_519_903n] },
    ]);
  });

  it("allows a top-up below 10 AUSD (the contract has no minimum on deposits)", async () => {
    const f = fake({ balance: 3_000_000n, accountId: 5273n });
    const r = await fundPerpl(account, 5_000_000n, f.clients);
    expect(r.amount6dp).toBe(3_000_000n);
    expect(r.action).toBe("deposit");
  });

  it("surfaces the real revert, not a different function's", async () => {
    const f = fake({
      balance: 20_000_000n,
      allowance: 99_000_000n,
      accountId: 5273n,
      simFail: { depositCollateral: revert("AccountFrozen") },
    });
    const err = await fundPerpl(account, 12_078_927n, f.clients).catch(
      (e) => e,
    );
    expect(revertName(err)).toBe("AccountFrozen");
    expect(f.writes).toEqual([]);
  });
});

describe("fundPerpl — guards", () => {
  it("sends nothing when the wallet holds no AUSD", async () => {
    const f = fake({ balance: 0n, accountId: 5273n });
    const err = await fundPerpl(account, 12_078_927n, f.clients).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(DepositNotSent);
    expect(f.writes).toEqual([]);
  });
});

describe("readPerplAccountId", () => {
  it("returns null only for AccountDoesNotExist", async () => {
    const f = fake({ balance: 0n, accountId: null });
    expect(await readPerplAccountId(f.clients.pub, OWNER)).toBeNull();
  });

  it("rethrows any other failure rather than guessing 'no account'", async () => {
    const f = fake({ balance: 0n, accountErr: new Error("rpc timeout") });
    await expect(readPerplAccountId(f.clients.pub, OWNER)).rejects.toThrow(
      "rpc timeout",
    );
  });

  it("reads from the real exchange address", () => {
    expect(PERPL_EXCHANGE_ADDRESS).toHaveLength(42);
    expect(AUSD_ADDRESS).toHaveLength(42);
  });
});

describe("explainDepositError", () => {
  it("says AccountExists in words, in both languages", () => {
    const e = revert("AccountExists");
    expect(explainDepositError(e, "en")).toMatch(
      /already have a Perpl account/,
    );
    expect(explainDepositError(e, "es")).toMatch(/Ya tienes una cuenta/);
  });

  it("says a short balance in words", () => {
    expect(
      explainDepositError(revert("ERC20InsufficientBalance"), "en"),
    ).toMatch(/Not enough AUSD/);
  });

  it("keeps the cancelled-signature message", () => {
    expect(
      explainDepositError(new Error("User rejected the request"), "en"),
    ).toMatch(/cancelled/);
  });

  it("falls back to a trimmed message", () => {
    expect(explainDepositError(new Error("boom"), "en")).toBe(
      "Deposit failed: boom",
    );
  });
});

describe("Invest run: swap -> deposit -> leash -> trade (mocked chain)", () => {
  const steps = ["swap", "deposit", "leash", "trade"] as const;
  const stub = async () => "0xok";

  it.each([
    ["new account", null],
    ["existing account", 5273n],
  ])(
    "completes all four steps for a %s, even when the swap landed short",
    async (_n, accountId) => {
      const f = fake({
        balance: 11_519_903n,
        allowance: 99_000_000n,
        accountId,
      });
      const r = await runPlan(
        steps,
        {
          swap: stub,
          deposit: async () =>
            (await fundPerpl(account, 12_078_927n, f.clients)).txHash,
          leash: stub,
          trade: stub,
        },
        (step, err) =>
          step === "deposit" ? explainDepositError(err, "en") : String(err),
      );
      expect(r.ok).toBe(true);
      expect(r.outcomes.map((o) => o.step)).toEqual([...steps]);
      expect(f.writes.map((w) => w.functionName)).toEqual([
        accountId === null ? "createAccount" : "depositCollateral",
      ]);
    },
  );

  it("stops at the deposit with a plain sentence, and never signs the leash", async () => {
    const f = fake({ balance: 0n, accountId: 5273n });
    let leashed = false;
    const r = await runPlan(
      steps,
      {
        swap: stub,
        deposit: async () =>
          (await fundPerpl(account, 12_078_927n, f.clients)).txHash,
        leash: async () => ((leashed = true), "0x"),
        trade: stub,
      },
      (step, err) =>
        step === "deposit" ? explainDepositError(err, "en") : String(err),
    );
    expect(r.ok).toBe(false);
    expect(r.failedAt).toBe("deposit");
    expect(r.outcomes.find((o) => !o.ok)?.error).toMatch(/No AUSD/);
    expect(r.outcomes.find((o) => !o.ok)?.nothingSent).toBe(true);
    expect(leashed).toBe(false);
  });
});

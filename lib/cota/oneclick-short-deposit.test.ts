import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ORDER_HEADROOM_BPS,
  orderNotionalAfterDeposit,
  type Plan,
} from "./oneclick";

// A deposit that lands short must shrink the order, or Perpl refuses it for
// margin. Numbers from 2026-12-07: planned 12.078927 AUSD, wallet held
// 11.519903, 5 AUSD already at the venue.
const plan = (over: Partial<Plan> = {}): Plan => ({
  ok: true,
  steps: ["deposit", "leash", "trade"],
  swapMonWei: 0n,
  depositAusd6: 12_078_927n,
  buyAusd6: 12_078_927n,
  savingsBps: 0n,
  tradeAusd6: 17_078_927n,
  chosenTooSmall: false,
  addLossReserve6: 0n,
  orderNotional6: (17_078_927n * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n,
  ...over,
});

describe("orderNotionalAfterDeposit", () => {
  it("is the plan's size when the full deposit landed", () => {
    const p = plan();
    expect(orderNotionalAfterDeposit(p, 12_078_927n)).toBe(p.orderNotional6);
    expect(orderNotionalAfterDeposit(p, 13_000_000n)).toBe(p.orderNotional6);
  });

  it("takes the shortfall out of the collateral and keeps the headroom", () => {
    const short = 12_078_927n - 11_519_903n; // 559_024
    const got = orderNotionalAfterDeposit(plan(), 11_519_903n);
    const collateral = 17_078_927n - short;
    expect(got).toBe((collateral * (10_000n - ORDER_HEADROOM_BPS)) / 10_000n);
    expect(got).toBeLessThan(plan().orderNotional6);
  });

  it("never exceeds the collateral actually there", () => {
    const got = orderNotionalAfterDeposit(plan(), 11_519_903n);
    expect(got).toBeLessThanOrEqual(5_000_000n + 11_519_903n);
  });

  it("keeps a leash clamp that was already smaller", () => {
    const p = plan({ orderNotional6: 8_000_000n });
    expect(orderNotionalAfterDeposit(p, 11_519_903n)).toBe(8_000_000n);
  });

  it("is zero, not negative, when nothing arrived and nothing was there", () => {
    const p = plan({ tradeAusd6: 12_078_927n });
    expect(orderNotionalAfterDeposit(p, 0n)).toBe(0n);
  });
});

// The trade step, with the deposit and network stubbed.
vi.mock("./deposit", async (orig) => ({
  ...(await orig<typeof import("./deposit")>()),
  fundPerpl: vi.fn(),
}));
vi.mock("./ausd-route", () => ({ swapMonToAusd: vi.fn() }));
vi.mock("./sign", () => ({
  signAndAnchorCota: vi.fn(),
  newBrowserNonce: () => "n",
}));

import { fundPerpl } from "./deposit";
import { buildRunners, type Carry } from "./oneclick-steps";

const ceilings = {
  venue: "perpl",
  markets: ["MON"],
  maxNotionalUsdE6: 1n,
  maxLeverageX100: 100n,
  maxDailyLossUsdE6: 1n,
  maxTradesPerDay: 1,
  durationSeconds: 1n,
} as never;

function runners(p: Plan, carry: Carry, minOrder6?: bigint) {
  return buildRunners({
    account: { address: "0x0" } as never,
    plan: p,
    ceilings,
    market: "MON",
    side: "long",
    notionalUsd: Number(p.orderNotional6) / 1e6,
    leverageX: 1,
    carry,
    minOrder6,
  });
}

describe("one-click trade after a short deposit", () => {
  const sent: { targetNotionalUsd: number }[] = [];
  afterEach(() => {
    sent.length = 0;
    vi.unstubAllGlobals();
  });
  const stubFetch = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return {
          ok: true,
          json: async () => ({ filled: true, accepted: true }),
        };
      }),
    );
  const deposited = (n: bigint) =>
    vi.mocked(fundPerpl).mockResolvedValue({
      action: "deposit",
      approveTx: null,
      txHash: "0xaa",
      amount6dp: n,
      requested6dp: 12_078_927n,
    });

  it("sends the shrunken size", async () => {
    stubFetch();
    deposited(11_519_903n);
    const carry: Carry = {
      digest: "d",
      wentThroughOrderBook: null,
      perplPart6: 11_519_903n,
    };
    const r = runners(plan(), carry);
    await r.deposit();
    expect(carry.depositedAusd6).toBe(11_519_903n);
    await r.trade();
    const want = Number(orderNotionalAfterDeposit(plan(), 11_519_903n)) / 1e6;
    expect(sent[0].targetNotionalUsd).toBe(want);
    expect(want).toBeLessThan(Number(plan().orderNotional6) / 1e6);
  });

  it("sends the plan's size when the deposit was whole", async () => {
    stubFetch();
    deposited(12_078_927n);
    const carry: Carry = {
      digest: "d",
      wentThroughOrderBook: null,
      perplPart6: 12_078_927n,
    };
    const r = runners(plan(), carry);
    await r.deposit();
    await r.trade();
    expect(sent[0].targetNotionalUsd).toBe(Number(plan().orderNotional6) / 1e6);
  });

  it("sends the plan's size when there was no deposit step", async () => {
    stubFetch();
    const carry: Carry = { digest: "d", wentThroughOrderBook: null };
    await runners(plan(), carry).trade();
    expect(sent[0].targetNotionalUsd).toBe(Number(plan().orderNotional6) / 1e6);
  });

  it("does not send an order that shrank under the venue minimum", async () => {
    stubFetch();
    deposited(11_519_903n);
    const carry: Carry = {
      digest: "d",
      wentThroughOrderBook: null,
      perplPart6: 11_519_903n,
    };
    const r = runners(plan(), carry, 100_000_000n);
    await r.deposit();
    await expect(r.trade()).rejects.toThrow(/under Perpl's minimum/);
    expect(sent).toEqual([]);
  });
});

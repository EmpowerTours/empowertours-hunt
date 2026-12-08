import { describe, expect, it } from "vitest";
import { addLoss6For, type PositionView } from "./venue/position-view";
import { readChainPosition, type ChainPosition } from "./venue/position-chain";
import { addNote, buildCards } from "./position-card";
import {
  planOneClick,
  type Balances,
  type Conditions,
  type OneClick,
} from "./oneclick";

// Account 5273, read on chain 2026-12-08: a MON long of 1,680 at $0.019329,
// collateral $35.258209, pnl -$19.586808 (funding -$0.327264 of it), mark
// $0.007864, free $20.228621.
const WEI = 10n ** 18n;
const long: PositionView = {
  pid: 1,
  market: "MON",
  side: "long",
  size: 1680,
  scaled: true,
  leverageX: 1,
  entryUsd: 0.019329,
};
const chain: ChainPosition = {
  lots: 1680,
  entryUsd: 0.019329,
  depositUsd: 35.258209,
  pnlUsd: -19.586808,
  fundingUsd: -0.327264,
  markUsd: 0.007864,
};

const cond: Conditions = {
  enrolled: true,
  hasLeash: true,
  monUsd: 0.007907,
  minDeposit6: 10_000_000n,
  minTrade6: 3_000_000n,
  gasReserveWei: WEI / 10n,
  slippageBps: 150n,
  targetMonWei: null,
  leashMaxNotional6: null,
  oneClickNotional6: 50_000_000n,
  minFillable6: 3_000_000n,
  addLoss6: addLoss6For([long], "MON", "long", {
    markUsd: 0.007864,
    askUsd: 0.007907,
  })!,
};
const bal = (perpl: bigint): Balances => ({
  walletMonWei: 3_691n * WEI,
  walletAusd6: 0n,
  perplAusd6: perpl,
});
const plan = (perpl: bigint): OneClick => planOneClick(bal(perpl), cond);

describe("buildCards", () => {
  it("shows the real figures from the exchange", () => {
    const [c] = buildCards([long], "MON", 0.0079, chain);
    expect(c.side).toBe("long");
    expect(c.size).toBe(1680);
    expect(c.entryUsd).toBe(0.019329);
    // The exchange's own mark wins over the quote.
    expect(c.markUsd).toBe(0.007864);
    expect(c.pnlUsd).toBeCloseTo(-19.586808, 6);
    // -19.586808 on the 32.47 the position needed at 1x: about -60.3%.
    expect(c.pnlPct).toBeCloseTo(-60.3, 1);
    expect(c.collateralUsd).toBeCloseTo(35.258209, 6);
    expect(c.equityUsd).toBeCloseTo(15.671401, 6);
    // Equity $15.67 is more than the $13.21 the position is worth now.
    expect(c.noLiquidation).toBe(true);
  });

  it("without exchange figures: price PnL only, nothing about collateral or liquidation", () => {
    const [c] = buildCards([long], "MON", 0.007864, null);
    expect(c.pnlUsd).toBeCloseTo((0.007864 - 0.019329) * 1680, 6);
    expect(c.collateralUsd).toBeNull();
    expect(c.equityUsd).toBeNull();
    expect(c.noLiquidation).toBe(false);
  });

  it("no PnL when there is no mark at all", () => {
    const [c] = buildCards([long], "MON", null, null);
    expect(c.pnlUsd).toBeNull();
    expect(c.pnlPct).toBeNull();
  });

  it("a long is not called safe when equity is under what it is worth", () => {
    const thin = { ...chain, depositUsd: 32.5, pnlUsd: -19.2 };
    const [c] = buildCards([long], "MON", 0.007864, thin);
    expect(c.equityUsd).toBeCloseTo(13.3, 6);
    expect(c.noLiquidation).toBe(true); // 13.3 > 13.21
    const thinner = { ...chain, depositUsd: 32.4, pnlUsd: -19.3 };
    expect(buildCards([long], "MON", 0.007864, thinner)[0].noLiquidation).toBe(
      false,
    );
  });

  it("a short is never given a no-liquidation claim", () => {
    const short: PositionView = { ...long, side: "short" };
    const [c] = buildCards([short], "MON", 0.007864, {
      ...chain,
      pnlUsd: 19.5,
    });
    expect(c.noLiquidation).toBe(false);
  });

  it("a short's PnL has the opposite sign", () => {
    const short: PositionView = { ...long, side: "short" };
    const [c] = buildCards([short], "MON", 0.007864, null);
    expect(c.pnlUsd).toBeCloseTo((0.019329 - 0.007864) * 1680, 6);
  });

  it("another market, or a side nobody can read, is shown raw", () => {
    const other: PositionView = {
      ...long,
      market: "#7",
      scaled: false,
      size: 4_000_000,
    };
    const unk: PositionView = { ...long, side: "unknown" };
    const cards = buildCards([other, unk], "MON", 0.007864, chain);
    expect(cards.map((c) => c.raw)).toEqual([true, true]);
    expect(cards[0].pnlUsd).toBeNull();
  });
});

describe("addNote", () => {
  const cards = buildCards([long], "MON", 0.007864, chain);

  it("blocked: the real account, with how much more collateral it needs", () => {
    const p = plan(20_228_621n);
    const n = addNote({ cards, market: "MON", side: "long", plan: p });
    if (n.kind !== "blocked") throw new Error("blocked");
    expect(n.lossUsd).toBeCloseTo(19.586808, 6);
    if (p.ok || !p.addLoss) throw new Error("blocked plan");
    expect(n.needUsd).toBeCloseTo(
      Number(p.addLoss.needFree6 - p.addLoss.free6) / 1e6,
      6,
    );
    // The same figure the panel's own add_loss screen uses: about $4.3 more.
    expect(n.needUsd).toBeGreaterThan(3.5);
    expect(n.needUsd).toBeLessThan(5);
  });

  it("room: with more collateral, says how much this press can add", () => {
    const p = plan(30_228_621n);
    const n = addNote({ cards, market: "MON", side: "long", plan: p });
    if (n.kind !== "room" || !p.ok) throw new Error("room");
    expect(n.addUsd).toBe(Number(p.orderNotional6) / 1e6);
    expect(n.addUsd).toBeGreaterThanOrEqual(3);
  });

  it("opposite: a short against the long is said plainly, whatever the plan", () => {
    const n = addNote({
      cards,
      market: "MON",
      side: "short",
      plan: plan(20_228_621n),
    });
    expect(n).toEqual({ kind: "opposite", held: "long", chosen: "short" });
  });

  it("a winning long just adds", () => {
    const up = buildCards([long], "MON", 0.03, {
      ...chain,
      markUsd: 0.03,
      pnlUsd: 17.9,
    });
    const p = planOneClick(bal(30_000_000n), { ...cond, addLoss6: 0n });
    const n = addNote({ cards: up, market: "MON", side: "long", plan: p });
    expect(n).toEqual({ kind: "adds", side: "long", gainUsd: 17.9 });
  });

  it("nothing to say with no position in the traded market", () => {
    expect(
      addNote({
        cards: buildCards([], "MON", 0.007864, null),
        market: "MON",
        side: "long",
        plan: plan(20_228_621n),
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("readChainPosition", () => {
  const reader = (r: unknown) => ({
    readContract: async () => {
      if (r instanceof Error) throw r;
      return r;
    },
  });
  const raw = {
    depositCNS: 35_258_209n,
    pricePNS: 19_329n,
    lotLNS: 1_680n,
    pnlCNS: -19_586_808n,
    premiumPnlCNS: -327_264n,
  };

  it("reads the real position into dollars", async () => {
    const p = await readChainPosition(reader([raw, 7_864n, true]), 10, 5273, 6);
    expect(p).toEqual(chain);
  });
  it("is null with no position, a failed read, or an invalid mark's price", async () => {
    expect(
      await readChainPosition(
        reader([{ ...raw, lotLNS: 0n }, 7_864n, true]),
        10,
        5273,
        6,
      ),
    ).toBeNull();
    expect(
      await readChainPosition(reader(new Error("rpc down")), 10, 5273, 6),
    ).toBeNull();
    const p = await readChainPosition(
      reader([raw, 7_864n, false]),
      10,
      5273,
      6,
    );
    expect(p?.markUsd).toBeNull();
  });
});

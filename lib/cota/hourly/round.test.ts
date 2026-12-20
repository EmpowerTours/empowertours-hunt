import { describe, expect, it } from "vitest";
import {
  bandEdges,
  bandMid,
  bandOf,
  bandStep,
  boardPoints,
  breakEven,
  defaultChips,
  expectedClose,
  holdTarget,
  lean,
  netIfClosesAt,
  placed,
  roundAt,
  BANDS,
  CHIPS,
  HOUR_MS,
  MIN_RUN_MS,
} from "./round";

const at = (iso: string) => Date.parse(iso);

describe("roundAt", () => {
  it("closes at the next top of the hour when that leaves the trade time to run", () => {
    const r = roundAt(at("2026-12-18T14:17:20Z"));
    expect(new Date(r.closesAt).toISOString()).toBe("2026-12-18T15:00:00.000Z");
    expect(new Date(r.locksAt).toISOString()).toBe("2026-12-18T14:30:00.000Z");
  });
  it("moves to the hour after once the lock has passed", () => {
    for (const t of ["2026-12-18T14:30:00Z", "2026-12-18T14:59:59Z"])
      expect(new Date(roundAt(at(t)).closesAt).toISOString()).toBe(
        "2026-12-18T16:00:00.000Z",
      );
  });
  it("always leaves between half an hour and an hour and a half", () => {
    for (let m = 0; m < 180; m++) {
      const now = at("2026-12-18T10:00:00Z") + m * 60_000 + 1;
      const r = roundAt(now);
      expect(r.closesAt % HOUR_MS).toBe(0);
      expect(r.locksAt).toBeGreaterThan(now);
      expect(r.closesAt - now).toBeGreaterThan(MIN_RUN_MS);
      expect(r.closesAt - now).toBeLessThanOrEqual(MIN_RUN_MS + HOUR_MS);
    }
  });
});

describe("bands", () => {
  it("matches the approved mock at 44,910", () => {
    expect(bandStep(44910)).toBe(150);
    expect(bandEdges(44910)).toEqual([
      44550, 44700, 44850, 45000, 45150, 45300,
    ]);
  });
  it("puts the price in the middle band", () => {
    for (const p of [0.008, 0.0321, 3.7, 97, 44910, 104233.5]) {
      const edges = bandEdges(p);
      expect(edges).toHaveLength(BANDS - 1);
      expect(bandOf(edges, p)).toBe(3);
    }
  });
  it("finds the band of any price, ends included", () => {
    const e = bandEdges(44910);
    expect(bandOf(e, 1)).toBe(0);
    expect(bandOf(e, 44549.99)).toBe(0);
    expect(bandOf(e, 44550)).toBe(1);
    expect(bandOf(e, 45299.99)).toBe(5);
    expect(bandOf(e, 45300)).toBe(6);
    expect(bandOf(e, 99999)).toBe(6);
    expect(bandMid(e, 0)).toBe(44475);
    expect(bandMid(e, 3)).toBe(44925);
    expect(bandMid(e, 6)).toBe(45375);
  });
});

describe("lean", () => {
  const e = bandEdges(44910);
  it("starts with all the chips placed, leaning up as in the mock", () => {
    expect(placed(defaultChips())).toBe(CHIPS);
    expect(lean(e, defaultChips(), 44910)).toBe("long");
  });
  it("follows the chips", () => {
    expect(lean(e, [100, 0, 0, 0, 0, 0, 0], 44910)).toBe("short");
    expect(lean(e, [0, 0, 0, 0, 0, 0, 100], 44910)).toBe("long");
  });
  it("is nothing with no chips or a spread centred on the price", () => {
    expect(lean(e, [0, 0, 0, 0, 0, 0, 0], 44910)).toBeNull();
    expect(expectedClose(e, [0, 0, 0, 0, 0, 0, 0])).toBeNull();
    expect(lean(e, [0, 0, 50, 0, 50, 0, 0], 44925)).toBeNull();
  });
});

describe("money", () => {
  it("charges the round trip even when the price does not move", () => {
    expect(netIfClosesAt("long", 10, 44910, 44910)).toBeCloseTo(-0.022, 6);
    expect(netIfClosesAt("short", 10, 44910, 44910)).toBeCloseTo(-0.022, 6);
  });
  it("pays a long when the price rises and a short when it falls", () => {
    expect(netIfClosesAt("long", 10, 44910, 45000)).toBeCloseTo(
      20 * (45000 / 44910 - 1) - 0.022,
      9,
    );
    expect(netIfClosesAt("short", 10, 44910, 45000)).toBeLessThan(0);
    expect(netIfClosesAt("short", 10, 44910, 44700)).toBeGreaterThan(0);
  });
  it("breaks even exactly at the break-even price", () => {
    for (const side of ["long", "short"] as const)
      expect(
        netIfClosesAt(side, 25, 44910, breakEven(side, 44910)),
      ).toBeCloseTo(0, 9);
  });
});

describe("boardPoints", () => {
  it("is zero for an even spread and for no chips", () => {
    expect(boardPoints([1, 1, 1, 1, 1, 1, 1], 4)).toBe(0);
    expect(boardPoints([0, 0, 0, 0, 0, 0, 0], 4)).toBe(0);
  });
  it("rewards chips on the band that closed and punishes a confident miss", () => {
    expect(boardPoints([0, 0, 0, 0, 100, 0, 0], 4)).toBe(86);
    expect(boardPoints([0, 0, 0, 0, 100, 0, 0], 2)).toBe(-114);
    expect(boardPoints(defaultChips(), 4)).toBeGreaterThan(
      boardPoints(defaultChips(), 1),
    );
  });
});

describe("holdTarget", () => {
  const edges = bandEdges(46481);
  it("is the chip-weighted close when that is past break-even", () => {
    const top = [0, 0, 0, 0, 0, 0, 100];
    expect(holdTarget("long", edges, top, 46481)).toBe(expectedClose(edges, top));
    expect(holdTarget("long", edges, top, 46481)!).toBeGreaterThan(
      breakEven("long", 46481),
    );
    const bottom = [100, 0, 0, 0, 0, 0, 0];
    expect(holdTarget("short", edges, bottom, 46481)).toBe(
      expectedClose(edges, bottom),
    );
    expect(holdTarget("short", edges, bottom, 46481)!).toBeLessThan(
      breakEven("short", 46481),
    );
  });
  it("never sits short of break-even after fees", () => {
    const middle = [0, 0, 0, 100, 0, 0, 0];
    const e = expectedClose(edges, middle)!;
    if (e < breakEven("long", 46481))
      expect(holdTarget("long", edges, middle, 46481)).toBe(
        breakEven("long", 46481),
      );
    if (e > breakEven("short", 46481))
      expect(holdTarget("short", edges, middle, 46481)).toBe(
        breakEven("short", 46481),
      );
    expect(holdTarget("long", edges, [0, 0, 0, 0, 0, 0, 0], 46481)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { createLatest } from "./latest";
import { planKeyFor } from "./savings";

describe("createLatest", () => {
  it("only the newest load is current", () => {
    const l = createLatest();
    const a = l.next();
    expect(l.isCurrent(a)).toBe(true);
    const b = l.next();
    expect(l.isCurrent(a)).toBe(false);
    expect(l.isCurrent(b)).toBe(true);
  });

  it("an older load finishing last cannot overwrite the newer one", async () => {
    const l = createLatest();
    let shown = "";
    const load = async (value: string, ms: number) => {
      const token = l.next();
      await new Promise((r) => setTimeout(r, ms));
      if (l.isCurrent(token)) shown = value;
    };
    // 10% starts first and finishes LAST; 50% is the setting on screen.
    await Promise.all([load("10%", 30), load("50%", 5)]);
    expect(shown).toBe("50%");
  });
});

describe("planKeyFor", () => {
  it("changes with the share and with the savings setting", () => {
    expect(planKeyFor(null, 10)).toBe(planKeyFor(null, 10));
    expect(planKeyFor(null, 10)).not.toBe(planKeyFor(null, 50));
    expect(planKeyFor(null, 10)).not.toBe(planKeyFor(30, 10));
    expect(planKeyFor(30, 10)).not.toBe(planKeyFor(80, 10));
  });
  it("treats an out-of-range setting as the clamped one", () => {
    expect(planKeyFor(null, 80)).toBe(planKeyFor(null, 50));
  });
});

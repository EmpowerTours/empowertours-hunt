import { describe, expect, it } from "vitest";
import { hourlyMoneyAllowed, hourlyPublic } from "./gate";

const ME = "0xf2b34F91F67C267f750A2780e71e3733CBe5587A";
const OTHER = "0x0000000000000000000000000000000000000001";

describe("the hourly board's money check", () => {
  it("is the allowlist unless the board is opened", () => {
    for (const raw of [undefined, "", "0", "true", "yes", " 1", "1 "]) {
      expect(hourlyPublic(raw)).toBe(false);
      expect(hourlyMoneyAllowed(OTHER, raw, ME)).toBe(false);
      expect(hourlyMoneyAllowed(ME, raw, ME)).toBe(true);
    }
  });
  it("lets any signed-in wallet through once opened, and still nobody without a wallet", () => {
    expect(hourlyPublic("1")).toBe(true);
    expect(hourlyMoneyAllowed(OTHER, "1", "")).toBe(true);
    for (const w of [null, undefined, ""])
      expect(hourlyMoneyAllowed(w, "1", ME)).toBe(false);
  });
});

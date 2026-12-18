import { describe, expect, it } from "vitest";
import {
  blockedCountries,
  DEFAULT_BLOCKED_COUNTRIES,
  hourlyCountryAllowed,
} from "./countries";

describe("hourly board countries", () => {
  it("allows Mexico and blocks the venue's own restricted places by default", () => {
    expect(hourlyCountryAllowed("MX", undefined)).toBe(true);
    expect(hourlyCountryAllowed("mx", undefined)).toBe(true);
    for (const c of [
      "US",
      "CA",
      "GB",
      "DE",
      "FR",
      "ES",
      "IR",
      "KP",
      "RU",
      "JP",
    ])
      expect(hourlyCountryAllowed(c, undefined)).toBe(false);
  });

  it("refuses when the country is unknown or malformed", () => {
    for (const c of [null, undefined, "", "XXX", "1A", "Mexico"])
      expect(hourlyCountryAllowed(c, undefined)).toBe(false);
  });

  it("lets the variable replace the list", () => {
    expect(hourlyCountryAllowed("US", "gb, fr")).toBe(true);
    expect(hourlyCountryAllowed("FR", "gb, fr")).toBe(false);
    expect([...blockedCountries("gb, fr")].sort()).toEqual(["FR", "GB"]);
  });

  it("keeps the default when the variable holds no country, so a typo cannot open everything", () => {
    for (const raw of ["", " , ", "none", "123"]) {
      expect(blockedCountries(raw).size).toBe(DEFAULT_BLOCKED_COUNTRIES.length);
      expect(hourlyCountryAllowed("US", raw)).toBe(false);
    }
  });

  it("has no duplicates and never lists Mexico", () => {
    expect(new Set(DEFAULT_BLOCKED_COUNTRIES).size).toBe(
      DEFAULT_BLOCKED_COUNTRIES.length,
    );
    expect(DEFAULT_BLOCKED_COUNTRIES).not.toContain("MX");
  });
});

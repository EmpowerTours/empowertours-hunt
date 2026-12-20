import { describe, expect, it } from "vitest";
import {
  generateReferralCode,
  normalizeReferralCode,
  readCookie,
} from "./code";
import { captureReferralFromUrl, storedReferralCode } from "./capture";

describe("referral codes", () => {
  it("generates 8-character codes from the unambiguous alphabet", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateReferralCode();
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
      expect(normalizeReferralCode(code)).toBe(code);
    }
  });

  it("uppercases and trims, and rejects anything malformed", () => {
    expect(normalizeReferralCode(" abcd2345 ")).toBe("ABCD2345");
    for (const bad of ["", "ABCD234", "ABCD23456", "ABCD234O", "ABCD2340", "<b>", null, 42]) {
      expect(normalizeReferralCode(bad)).toBeNull();
    }
  });

  it("reads a cookie out of a Cookie header", () => {
    expect(readCookie("a=1; hunt_ref=ABCD2345; b=2", "hunt_ref")).toBe("ABCD2345");
    expect(readCookie("a=1", "hunt_ref")).toBeNull();
    expect(readCookie(null, "hunt_ref")).toBeNull();
    expect(readCookie("hunt_ref=%", "hunt_ref")).toBeNull();
  });
});

describe("capturing ?ref= in the browser", () => {
  function fakeBrowser() {
    const store = new Map<string, string>();
    let cookie = "";
    (globalThis as Record<string, unknown>).location = { protocol: "https:" };
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    (globalThis as Record<string, unknown>).document = {
      get cookie() {
        return cookie;
      },
      set cookie(v: string) {
        cookie = v.split(";")[0];
      },
    };
    return { store, cookie: () => cookie };
  }

  it("stores a valid code from the URL in a cookie and localStorage", () => {
    const b = fakeBrowser();
    expect(captureReferralFromUrl("?ref=abcd2345&x=1")).toBe("ABCD2345");
    expect(b.cookie()).toBe("hunt_ref=ABCD2345");
    expect(b.store.get("hunt_ref")).toBe("ABCD2345");
    expect(storedReferralCode()).toBe("ABCD2345");
  });

  it("stores nothing for a missing or malformed code", () => {
    const b = fakeBrowser();
    expect(captureReferralFromUrl("")).toBeNull();
    expect(captureReferralFromUrl("?ref=nope")).toBeNull();
    expect(b.cookie()).toBe("");
    expect(storedReferralCode()).toBeNull();
  });

  it("falls back to localStorage when the cookie is gone", () => {
    const b = fakeBrowser();
    b.store.set("hunt_ref", "WXYZ2345");
    expect(storedReferralCode()).toBe("WXYZ2345");
  });
});

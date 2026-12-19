import { describe, expect, it } from "vitest";
import { buildXShareUrl, shareTargetUrl, shareText } from "./x";

const EMOJI =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{1F1E6}-\u{1F1FF}]/u;

function params(href: string) {
  return new URL(href).searchParams;
}

describe("Share on X link builder", () => {
  it("uses the X post intent", () => {
    const u = new URL(buildXShareUrl({ moment: "dime", locale: "en" }));
    expect(u.origin + u.pathname).toBe("https://x.com/intent/post");
  });

  for (const moment of ["dime", "cache", "spawn"] as const) {
    for (const locale of ["en", "es"]) {
      it(`${moment} ${locale}: text has no emojis`, () => {
        const text = shareText(moment, locale);
        expect(text.length).toBeGreaterThan(10);
        expect(EMOJI.test(text)).toBe(false);
        const p = params(buildXShareUrl({ moment, locale }));
        expect(p.get("text")).toBe(text);
        expect(EMOJI.test(p.get("text") ?? "")).toBe(false);
      });
    }
  }

  it("uses Spanish text for es and English otherwise", () => {
    expect(shareText("cache", "es")).toMatch(/^Acabo de encontrar/);
    expect(shareText("cache", "en")).toMatch(/^I just found/);
    expect(shareText("cache", "fr")).toBe(shareText("cache", "en"));
  });

  it("links /dime for the song claim and the site root otherwise", () => {
    expect(shareTargetUrl("dime", null)).toBe(
      "https://hunt.empowertours.xyz/dime",
    );
    expect(shareTargetUrl("cache", null)).toBe("https://hunt.empowertours.xyz/");
    expect(shareTargetUrl("spawn", null)).toBe("https://hunt.empowertours.xyz/");
  });

  it("attaches ?ref=CODE when the player has a code", () => {
    expect(shareTargetUrl("dime", "abcd2345")).toBe(
      "https://hunt.empowertours.xyz/dime?ref=ABCD2345",
    );
    const p = params(
      buildXShareUrl({ moment: "spawn", locale: "es", referralCode: "WXYZ2345" }),
    );
    expect(p.get("url")).toBe("https://hunt.empowertours.xyz/?ref=WXYZ2345");
  });

  it("ignores a malformed referral code", () => {
    expect(shareTargetUrl("dime", "<script>")).toBe(
      "https://hunt.empowertours.xyz/dime",
    );
    expect(shareTargetUrl("dime", "O0O0O0O0")).toBe(
      "https://hunt.empowertours.xyz/dime",
    );
  });

  it("never links to a hunt page, so no hunt or cache id is shared", () => {
    for (const moment of ["dime", "cache", "spawn"] as const) {
      const target = new URL(shareTargetUrl(moment, "ABCD2345"));
      expect(target.pathname.startsWith("/hunt")).toBe(false);
      expect([...target.searchParams.keys()]).toEqual(["ref"]);
    }
  });
});

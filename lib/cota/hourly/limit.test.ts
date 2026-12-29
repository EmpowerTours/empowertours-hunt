import { describe, expect, it } from "vitest";
import {
  agentPhase,
  END_MARGIN_S,
  ENDING_SOON_S,
  endsIfSigned,
  lastsDays,
  limitEnd,
  limitOver,
  limitState,
  type LimitFacts,
} from "./limit";
import { LIMIT } from "./mandate";
import type { AgentRule } from "./agent";

const NOW = 1_798_500_000;
const limit = (over: Partial<LimitFacts> = {}, endsIn = 3 * 86_400) => ({
  stopped: false,
  key_present: true,
  mandate: { not_after: NOW + endsIn },
  ...over,
});
const rule = (over: Partial<AgentRule> = {}): AgentRule => ({
  id: "r",
  at: NOW - 86_400,
  notional_usd: 20,
  leverage: 2,
  target_bps: 30,
  max_trades_per_day: 6,
  not_after: NOW + 3 * 86_400 - END_MARGIN_S,
  stopped_at: null,
  ...over,
});

describe("limitState", () => {
  it("is unknown until the status is read", () => {
    expect(limitState(null, NOW * 1000)).toBeNull();
    expect(limitOver(null)).toBe(false);
  });
  it("is active, then ending in the last day, then ended", () => {
    expect(limitState(limit(), NOW * 1000)).toBe("active");
    expect(limitState(limit({}, ENDING_SOON_S), NOW * 1000)).toBe("ending");
    expect(limitState(limit({}, 1), NOW * 1000)).toBe("ending");
    expect(limitState(limit({}, 0), NOW * 1000)).toBe("ended");
    expect(limitState(limit({}, -60), NOW * 1000)).toBe("ended");
  });
  it("is inactive once stopped, or once its key is gone or replaced", () => {
    expect(limitState(limit({ stopped: true }), NOW * 1000)).toBe("inactive");
    expect(limitState(limit({ key_present: false }), NOW * 1000)).toBe(
      "inactive",
    );
  });
  it("reads an end time that is not a number as ended, never as live", () => {
    expect(limitState(limit({}, NaN), NOW * 1000)).toBe("ended");
  });
  it("asks for a new limit only when this one is over", () => {
    expect(limitOver("ended")).toBe(true);
    expect(limitOver("inactive")).toBe(true);
    expect(limitOver("ending")).toBe(false);
    expect(limitOver("active")).toBe(false);
  });
});

describe("agentPhase", () => {
  it("is running while a rule is on inside a live limit", () => {
    expect(agentPhase({ now: NOW, rule: rule() }, limit())).toBe("running");
  });
  it("is ready with a live limit and no rule on", () => {
    expect(agentPhase({ now: NOW, rule: null }, limit())).toBe("ready");
    expect(
      agentPhase({ now: NOW, rule: rule({ stopped_at: NOW - 5 }) }, limit()),
    ).toBe("ready");
  });
  it("is over when the limit ended, though its rule was never turned off", () => {
    const ended = limit({}, -3600);
    const left = rule({ not_after: NOW - 3600 - END_MARGIN_S });
    expect(agentPhase({ now: NOW, rule: left }, ended)).toBe("over");
    // The same before the limit's own status has been read.
    expect(agentPhase({ now: NOW, rule: left }, null)).toBe("over");
  });
  it("is over when the limit ended and no rule was ever signed", () => {
    expect(agentPhase({ now: NOW, rule: null }, limit({}, -1))).toBe("over");
  });
  it("is over when the limit was stopped or replaced under a rule", () => {
    expect(
      agentPhase({ now: NOW, rule: rule() }, limit({ stopped: true })),
    ).toBe("over");
    expect(
      agentPhase({ now: NOW, rule: rule() }, limit({ key_present: false })),
    ).toBe("over");
  });
  it("is closing in the last minutes, when a rule can no longer start", () => {
    const last = limit({}, END_MARGIN_S - 1);
    expect(agentPhase({ now: NOW, rule: null }, last)).toBe("closing");
    expect(
      agentPhase({ now: NOW, rule: rule({ not_after: NOW - 1 }) }, last),
    ).toBe("closing");
  });
  it("keeps a running agent reachable when nothing says its limit is over", () => {
    expect(agentPhase({ now: NOW, rule: rule() }, null)).toBe("running");
  });
});

describe("limitEnd", () => {
  it("comes from the limit, or from its rule until the limit is read", () => {
    expect(limitEnd({ rule: rule() }, limit({}, 50))).toBe(NOW + 50);
    expect(limitEnd({ rule: rule() }, null)).toBe(NOW + 3 * 86_400);
    expect(limitEnd({ rule: null }, null)).toBeNull();
  });
});

describe("picking how long a limit lasts", () => {
  it("shows the end that Mandate would sign for", () => {
    for (const days of LIMIT.daysChoices) {
      const ends = endsIfSigned(NOW * 1000 + 999, days);
      expect(ends).toBe(NOW + days * 86_400);
      expect(lastsDays({ notBefore: NOW, notAfter: ends }, days)).toBe(true);
    }
  });
  it("does not take one length for another", () => {
    const week = { notBefore: NOW, notAfter: NOW + 7 * 86_400 };
    expect(lastsDays(week, 30)).toBe(false);
    expect(lastsDays({ ...week, notAfter: week.notAfter + 1 }, 7)).toBe(false);
    expect(lastsDays({}, 7)).toBe(false);
    // Times that arrive as text are read the same way.
    expect(
      lastsDays(
        { notBefore: String(NOW), notAfter: String(NOW + 7 * 86_400) },
        7,
      ),
    ).toBe(true);
  });
  it("never opens on its own last day, whichever length was picked", () => {
    for (const days of LIMIT.daysChoices)
      expect(limitState(limit({}, days * 86_400), NOW * 1000)).toBe("active");
  });
});

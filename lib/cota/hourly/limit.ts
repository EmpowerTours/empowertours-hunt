// Where a signed limit is in its life, for every screen that has to say so.
//
// A limit is signed for the days its player picks and then ends. Nothing renews
// it: the player signs each new one. These functions only read what Mandate
// reports; Mandate itself refuses any order outside the signed window, whatever
// a screen shows.

import type { AgentStatus } from "./agent";

/** A rule ends this long before the limit does, so there is still a key to sell with. */
export const END_MARGIN_S = 600;
/** From this long before the end, the screens say that the end is near. */
export const ENDING_SOON_S = 24 * 3600;

/** The part of a limit's status that says whether it can still be used. */
export interface LimitFacts {
  stopped: boolean;
  /** False once the key is removed, or once a newer limit has taken its place. */
  key_present: boolean;
  mandate: { not_after: number };
}

export type LimitState = "active" | "ending" | "ended" | "inactive";

/**
 * `ended` ran out by itself. `inactive` was stopped, or a newer limit replaced
 * it. Null while the status has not been read: an unknown is not an answer.
 */
export function limitState(
  status: LimitFacts | null,
  nowMs: number,
): LimitState | null {
  if (status === null) return null;
  const endsMs = status.mandate.not_after * 1000;
  // Written so that an end time that is not a number reads as ended, not live.
  if (!(endsMs > nowMs)) return "ended";
  if (status.stopped || !status.key_present) return "inactive";
  return endsMs - nowMs <= ENDING_SOON_S * 1000 ? "ending" : "active";
}

/** Whether a new limit has to be signed before anything can trade again. */
export const limitOver = (state: LimitState | null): boolean =>
  state === "ended" || state === "inactive";

/**
 * What the agent page is about:
 * - `running`: a rule is on and can still be turned off;
 * - `closing`: the limit's last minutes, too late to start a rule in;
 * - `over`: the limit ended or is no longer active, so a new one comes first;
 * - `ready`: a usable limit with no rule on.
 *
 * A rule that outlived its limit is `over`, not `running`: Mandate keeps the
 * rule on file until its owner turns it off, but it can never buy again.
 * Judged by Mandate's clock (`agent.now`) and not the phone's, so a phone with
 * the wrong time cannot hide a running agent's off switch.
 */
export type AgentPhase = "running" | "closing" | "over" | "ready";

export function agentPhase(
  agent: Pick<AgentStatus, "now" | "rule">,
  status: LimitFacts | null,
): AgentPhase {
  const limit = limitState(status, agent.now * 1000);
  if (limitOver(limit)) return "over";
  const endsS = limitEnd(agent, status);
  if (endsS !== null && !(endsS > agent.now)) return "over";
  if (endsS !== null && endsS - END_MARGIN_S <= agent.now) return "closing";
  return agent.rule !== null && agent.rule.stopped_at === null
    ? "running"
    : "ready";
}

/** When the limit ends, in seconds; read off the rule until the status is in. */
export function limitEnd(
  agent: Pick<AgentStatus, "rule">,
  status: LimitFacts | null,
): number | null {
  if (status) return status.mandate.not_after;
  return agent.rule ? agent.rule.not_after + END_MARGIN_S : null;
}

/** A moment as "29 Dec, 08:11" in the page's language and the phone's time zone. */
export function momentLabel(atS: number, lang: "en" | "es"): string {
  const at = new Date(atS * 1000);
  const day = at.toLocaleDateString(lang === "es" ? "es-MX" : "en-GB", {
    day: "numeric",
    month: "short",
  });
  const time = at.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `${day}, ${time}`;
}

/** When a limit signed at `nowMs` for `days` days ends, in seconds. */
export const endsIfSigned = (nowMs: number, days: number): number =>
  Math.floor(nowMs / 1000) + days * 86_400;

/** Whether the limit about to be signed runs for exactly `days` days. */
export const lastsDays = (
  message: Record<string, unknown>,
  days: number,
): boolean =>
  Number(message.notAfter) - Number(message.notBefore) === days * 86_400;

/** The signing screen, and back to the agent afterwards when it was asked from there. */
export const SIGN_HREF = "/cota/enroll";
export const SIGN_FOR_AGENT_HREF = "/cota/enroll?next=agent";

"use client";

import Link from "next/link";
import {
  trackActivation,
  trackCoreAction,
  trackFeature,
} from "@/components/analytics/track";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClaimSigner } from "@/app/providers";
import { useGeolocation } from "@/components/hooks/useGeolocation";
import { useHeading } from "@/components/hooks/useHeading";
import { useHint } from "@/components/hooks/useHint";
import { useTicker } from "@/components/hooks/useTicker";
import { useScreenAwake } from "@/components/hooks/useScreenAwake";
import { BandReadout } from "@/components/hunt/BandReadout";
import {
  ClaimButton,
  useClaimGate,
  type ClaimPhase,
} from "@/components/hunt/ClaimButton";
import { FindReveal } from "@/components/hunt/FindReveal";
import { ShareOnX } from "@/components/share/ShareOnX";
import { FixReadout } from "@/components/hunt/FixReadout";
import {
  EditionCard,
  type EditionOfferView,
} from "@/components/hunt/EditionCard";
import { payFromPasskey } from "@/lib/auth/signIn";
import {
  playChime,
  unlockAudio,
  whySilent,
  type SilenceReason,
} from "@/lib/hunt/chime";
import { SpawnPanel } from "@/components/hunt/SpawnPanel";
import {
  ApiError,
  SignerMissingError,
  collectSpawn,
  fetchHunt,
  checkIn,
  scanSpawns,
  submitClaim,
} from "@/components/hunt/client";
import { isTerminalSpawnReason } from "@/components/hunt/copy";
import { useSpawnReason } from "@/components/hunt/useSpawnReason";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import { SoundToggle } from "@/components/hunt/SoundToggle";
import { useTranslations } from "next-intl";
import {
  bearingDegrees,
  haversineMeters,
  pickRange,
} from "@/components/hunt/geo";
import type {
  ClaimFound,
  ClaimRefusalReason,
  PublicHunt,
  PublicSpawn,
} from "@/components/hunt/types";
import { RadarScope, type SpawnMark } from "@/components/radar/RadarScope";
import { Note } from "@/components/ui/primitives";
import { formatMon, weiOrZero } from "@/components/hunt/format";

/* ---------------------------------------------------------------------------
   The hunt screen.

   Owns exactly one GPS watch, one 1-second clock, one throttled hint poll and
   one slow spawn scan. Nothing below it opens a timer of its own.

   RATE-LIMIT BUDGET (lib/ratelimit.ts, per player per minute):
     hint       12  — useHint self-throttles to at most 10
     claim       5  — user-initiated only
     spawn       6  — COLLECT ONLY.
     spawnScan  20  — the 30s scan (2/min) and the edition poll.

   These were one bucket of 6 until 2026-10-05 and the arithmetic in this
   comment was wrong, which is how a player lost a drop. A collect costs TWO
   tokens, not one: the `finally` below forces a rescan, on failure as well as
   success. So two scans plus two taps was already 6/6, and the third tap came
   back "slow down" with 18s left on a 1 MON spawn. Discovery now has its own
   bucket, so no amount of polling can spend a collect token. If you ever point
   a poll at `spawn` again, you reintroduce exactly this.
--------------------------------------------------------------------------- */

const SPAWN_SCAN_MS = 30_000;

/** Used until `GET /api/hunt/[huntId]` exists. Matches the schema defaults. */
const FALLBACK_HUNT = {
  maxAccuracyM: 30,
  cooldownSeconds: 60,
} as const;

export function HuntScreen({ huntId }: { huntId: string }) {
  const now = useTicker(1_000);
  const signer = useClaimSigner();
  const geo = useGeolocation(true);
  const fix = geo.fix;

  // The compass. Null heading means north-up, and the header says so — a scope
  // that silently claims to be heading-up while pointing at an arbitrary
  // direction is worse than one the player knows to read against north.
  const compass = useHeading(true);

  /* --- Hunt metadata ---------------------------------------------------- */
  const [hunt, setHunt] = useState<PublicHunt | null>(null);
  const [huntMissing, setHuntMissing] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchHunt(huntId, controller.signal)
      .then(setHunt)
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.notImplemented) setHuntMissing(true);
      });
    return () => controller.abort();
  }, [huntId]);

  const maxAccuracyM = hunt?.maxAccuracyM ?? FALLBACK_HUNT.maxAccuracyM;
  const cooldownSeconds =
    hunt?.cooldownSeconds ?? FALLBACK_HUNT.cooldownSeconds;
  const huntActive = hunt?.active ?? true;

  /* --- Proximity -------------------------------------------------------- */
  const hint = useHint(huntId, fix, huntActive);

  /* --- Spawns ----------------------------------------------------------- */
  const [spawns, setSpawns] = useState<PublicSpawn[]>([]);
  // Spawn ids already announced. A ref, not state: it must not cause a render,
  // and the effect that reads it has to see the previous value, not a queued
  // one.
  const announced = useRef<Set<string>>(new Set());
  const [scanReason, setScanReason] = useState<string | null>(null);
  const [scanStopped, setScanStopped] = useState(false);
  // A REASON, not a sentence.
  //
  // This used to hold the translated string, set inside an effect whose deps
  // are [huntId, scanEnabled, scanTick] — so switching language re-rendered
  // every label around it and left this one frozen in the old locale. Reported
  // from a phone: an English screen showing "Inicia sesión para recibir
  // premios." Storing the key and translating at render makes that
  // unrepresentable rather than merely fixed.
  //
  // `message` carries server text, which has no key to translate.
  const [spawnError, setSpawnError] = useState<
    | { key: "signInForSpawns" | "spawnFeedUnreachable" }
    | { message: string }
    | null
  >(null);
  const [selectedSpawnId, setSelectedSpawnId] = useState<string | null>(null);
  const spawnReason = useSpawnReason();
  const tPayout = useTranslations("payout");
  const tGps = useTranslations("gps");
  const tHunt = useTranslations("hunt");
  const tNav = useTranslations("nav");
  const tWallet = useTranslations("wallet");
  const tRefusal = useTranslations("refusal");
  const [collectingId, setCollectingId] = useState<string | null>(null);
  const [collectNote, setCollectNote] = useState<{
    text: string;
    tone: "success" | "warn";
  } | null>(null);
  const [scanTick, setScanTick] = useState(0);

  /* --- Editions ---------------------------------------------------------
     A chance encounter, not a place. Polled on the same tick as the spawn
     scan because the server decides whether one is due — the client cannot
     know, so asking IS the trigger. Everything about where the hunter is
     standing is irrelevant here; see lib/hunt/edition.ts. */
  const [edition, setEdition] = useState<{
    offer: EditionOfferView;
    payTo: string | null;
    alreadyHeld: boolean;
    /** Null when the chain could not be read — never rendered as zero. */
    walletBalanceWei: string | null;
    gasBufferWei: string | null;
  } | null>(null);

  useEffect(() => {
    if (!huntActive) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/hunt/${huntId}/edition`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const body = (await res.json()) as {
          offered?: boolean;
          payTo?: string | null;
          alreadyHeld?: boolean;
          walletBalanceWei?: string | null;
          gasBufferWei?: string | null;
          edition?: EditionOfferView;
        };
        if (body.offered && body.edition) {
          setEdition({
            offer: body.edition,
            payTo: body.payTo ?? null,
            alreadyHeld: body.alreadyHeld ?? false,
            // Both branches of the route send these; `?? null` is the honest
            // fallback for an older server, and the card reads null as "could
            // not ask" and leaves BUY enabled rather than claiming a shortfall.
            walletBalanceWei: body.walletBalanceWei ?? null,
            gasBufferWei: body.gasBufferWei ?? null,
          });
        }
      } catch {
        // A missed poll is a non-event: the next tick asks again, and an
        // encounter nobody was shown is simply one that did not happen.
      }
    })();
    return () => controller.abort();
  }, [huntId, huntActive, scanTick]);

  const answerEdition = useCallback(
    async (answer: "yes" | "no", paymentTxHash?: string) => {
      const id = edition?.offer.id;
      // Close on "no" immediately. A dismissal that waits on the network
      // feels broken while a spawn is ticking down behind the card.
      if (answer === "no") setEdition(null);
      if (!id) return { ok: true };
      try {
        const res = await fetch(`/api/hunt/${huntId}/edition/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ editionId: id, answer, paymentTxHash }),
        });
        const body = (await res.json()) as { ok?: boolean; reason?: string };
        return { ok: body.ok === true, reason: body.reason };
      } catch {
        return { ok: false, reason: "network" };
      }
    },
    [edition, huntId],
  );

  // Whether the hunt even has spawns is only knowable from hunt metadata that
  // does not exist yet, so the first scan runs regardless and the server's own
  // `spawn_disabled` answer stops it. Guessing "off" would hide a live mechanic;
  // guessing "on" forever would burn rate-limit tokens.
  const scanEnabled = huntActive && !scanStopped;

  useEffect(() => {
    if (!scanEnabled) return;
    const id = window.setInterval(
      () => setScanTick((n) => n + 1),
      SPAWN_SCAN_MS,
    );
    return () => window.clearInterval(id);
  }, [scanEnabled]);

  /**
   * Check in before scanning.
   *
   * Spawns anchor to a verified position, and until this ran the scan returned
   * `no_verified_position` forever — the player walked and nothing appeared.
   *
   * ## Why `fix` is a ref and not a dependency
   *
   * It was a dependency, and that broke the feature outdoors. `fix` changes on
   * every GPS update; on a moving phone reporting ±2m that is roughly every
   * second. Each change re-ran the effect, whose cleanup aborted the in-flight
   * check-in — so on exactly the device this is built for, walking, the
   * request never survived long enough to land.
   *
   * The cooldown made it worse rather than papering over it: it was stamped
   * when the request STARTED, so each aborted attempt still burned the full
   * sixty seconds before another was allowed. Reported from the street as
   * "walked a few blocks, nothing spawned", with GPS at ±2m.
   *
   * Now the latest fix is read from a ref at send time, the effect is driven
   * by the tick alone, and only a COMPLETED attempt spends the cooldown.
   */
  const fixRef = useRef(fix);
  useEffect(() => {
    fixRef.current = fix;
  }, [fix]);

  /**
   * Start the moment there is a position, not on the next tick.
   *
   * The check-in above is driven by `scanTick` alone, for the good reason
   * documented there. The cost was a dead first half-minute: on open the
   * effect runs once with no fix and returns, the fix lands two seconds later,
   * and nothing re-runs it until the 30s interval fires. Reported from a
   * phone — the "getting your hunt ready" bar finishes and then the game
   * simply does not start.
   *
   * Depending on a BOOLEAN rather than on `fix` is what makes this safe. It
   * flips once, when the first fix arrives, so it cannot reintroduce the
   * regression that made `fix` a ref: a walking player's ±2m updates leave
   * `hasFix` true and fire nothing. It is a dependency of the check-in effect
   * below rather than a setState here, because a setState in an effect body
   * is a cascading render and the lint rightly refuses it.
   */
  const hasFix = fix !== null;

  const lastCheckInRef = useRef(0);

  useEffect(() => {
    if (!scanEnabled) return;
    const current = fixRef.current;
    if (current === null) return;
    if (Date.now() - lastCheckInRef.current < cooldownSeconds * 1000) return;

    // Deliberately NOT aborted on cleanup. This is a small POST whose whole
    // job is to land; cancelling it because the GPS moved is what broke it.
    // A late reply is simply ignored.
    let ignore = false;
    checkIn(huntId, current)
      .then((r) => {
        if (ignore) return;
        lastCheckInRef.current = Date.now();
        // A refused check-in is worth showing: it is almost always GPS
        // accuracy, which the player can fix by stepping outside.
        //
        // CLEARED ON SUCCESS, which it was not before. The reason was only ever
        // set, never unset, so one refusal while the fix was still settling sat
        // on screen indefinitely — a player watching their accuracy improve to
        // inside the limit was still being told it was too coarse. A message
        // that outlives the condition it describes is worse than no message,
        // because it sends them off fixing something that is already fine.
        setScanReason(!r.ok && r.reason ? r.reason : null);
        // Position verification is the gate on everything else in the game, so
        // how often it SUCCEEDS is the health metric for the whole Hunt side.
        // No coordinates: `ok` and a fixed reason string, nothing more.
        trackFeature("check_in", {
          ok: r.ok === true,
          ...(r.ok ? {} : { reason: String(r.reason ?? "unknown") }),
        });
        // Scan NOW rather than at the next 30s tick. Until the check-in lands
        // the scan can only answer `no_verified_position`, so the first useful
        // scan is this one — waiting for the interval is the other half of the
        // dead first half-minute. Safe from looping: this re-runs the effect,
        // but the cooldown guard above has just been stamped, so it returns.
        setScanTick((n) => n + 1);
      })
      .catch(() => {
        // Leave the cooldown unspent so the next tick retries promptly.
      });
    return () => {
      ignore = true;
    };
  }, [scanEnabled, huntId, cooldownSeconds, scanTick, hasFix]);

  useEffect(() => {
    if (!scanEnabled) return;
    const controller = new AbortController();
    scanSpawns(huntId, controller.signal)
      .then((result) => {
        setSpawns(result.spawns);
        setScanReason(result.spawned ? null : result.reason);
        setSpawnError(null);
        if (isTerminalSpawnReason(result.reason)) setScanStopped(true);
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) {
          setScanStopped(true);
          setSpawnError({ key: "signInForSpawns" });
          return;
        }
        // A 429 here is self-inflicted only if something else is scanning; back
        // off rather than hammering a money-path limiter.
        if (e instanceof ApiError && e.status === 429) return;
        setSpawnError(
          e instanceof ApiError
            ? { message: e.message }
            : { key: "spawnFeedUnreachable" },
        );
      });
    return () => controller.abort();
  }, [huntId, scanEnabled, scanTick]);

  // Bearings and distances are computed once here and shared by the scope and
  // the list, so the two can never disagree about where a blip is.
  const marks = useMemo<SpawnMark[]>(() => {
    if (fix === null) return [];
    return spawns
      .filter((s) => new Date(s.expiresAt).getTime() > now)
      .map((spawn) => {
        const distanceMeters = haversineMeters(fix, spawn);
        return {
          spawn,
          distanceMeters,
          bearingDeg: bearingDegrees(fix, spawn),
          inReach: distanceMeters <= spawn.radiusMeters,
        };
      })
      .sort((a, b) => a.distanceMeters - b.distanceMeters);
  }, [spawns, fix, now]);

  const rangeMeters = useMemo(() => {
    const furthest = marks.reduce(
      (max, m) => Math.max(max, m.distanceMeters),
      0,
    );
    return pickRange(furthest, 500);
  }, [marks]);

  /* --- Claiming --------------------------------------------------------- */
  const [phase, setPhase] = useState<ClaimPhase>("idle");
  const [refusal, setRefusal] = useState<ClaimRefusalReason | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [find, setFind] = useState<ClaimFound | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const claimAbort = useRef<AbortController | null>(null);

  useEffect(() => () => claimAbort.current?.abort(), []);

  const cooldownSecondsLeft = Math.max(
    0,
    Math.ceil((cooldownUntil - now) / 1000),
  );

  const gate = useClaimGate({
    fix,
    maxAccuracyM,
    phase,
    cooldownSecondsLeft,
    complete: hint.complete,
    cacheless: hint.cacheless,
    huntActive,
  });

  const onClaim = useCallback(async () => {
    if (fix === null || !gate.ready) return;

    unlockAudio();
    setRefusal(null);
    setClaimError(null);
    claimAbort.current?.abort();
    const controller = new AbortController();
    claimAbort.current = controller;

    // Signing is its own phase because a passkey prompt takes a visible moment,
    // and a button that says "checking" through a passkey sheet reads as a hang.
    setPhase(signer ? "signing" : "submitting");

    try {
      const result = await submitClaim(huntId, fix, signer, controller.signal);
      if (controller.signal.aborted) return;

      if (result.found) {
        playChime("success");
        setFind(result);
        setCooldownUntil(Date.now() + cooldownSeconds * 1_000);
        hint.refresh();
        // Finding a cache is the core job on the Hunt side, so the first one
        // is an activation — and only the server knows which is first. The
        // reward amount is deliberately not sent: it is the player's money.
        if (result.isFirstFind === true) trackActivation("cache_found");
        trackCoreAction("cache_found", { found: true });
      } else {
        setRefusal(result.reason);
        // The refusal reason is one of a fixed set from the validator
        // (too far, implausible speed, already found, budget exhausted), so it
        // is safe to send and it is the only way to see WHY people fail.
        trackCoreAction("cache_found", {
          found: false,
          reason: String(result.reason),
        });
      }
    } catch (e: unknown) {
      if (controller.signal.aborted) return;
      setClaimError(
        e instanceof ApiError
          ? e.message
          : e instanceof Error
            ? e.message
            : tHunt("claimNotSentBody"),
      );
    } finally {
      if (!controller.signal.aborted) setPhase("idle");
    }
  }, [fix, gate.ready, signer, huntId, cooldownSeconds, hint]);

  // The unlock listener lives in app/providers.tsx, not here. The gesture
  // that matters is the tap that OPENS a hunt, which happens on the hunt list
  // before this component exists — a listener mounted here never sees it, and
  // a player who then simply walks never taps again.

  // The cache band, when it first goes BURNING.
  //
  // There is no cache marker on the scope on purpose — drawing a blip at a
  // buried cache would give away the thing the player is meant to find. The
  // whole instrument turning red IS the signal, and a player walking with the
  // phone down never sees it. So the hottest band gets the same quiet two
  // notes a spawn gets.
  //
  // Only on ENTERING burning, not for every poll while inside it: the band is
  // recomputed continuously and a sound on each one would be an alarm. It
  // re-arms as soon as the player cools off, so stepping out and back in
  // sounds again, which is the correct reading of "you are on it now".
  const [silence, setSilence] = useState<SilenceReason>(null);

  // Hold the screen on while there is a fix and the hunt is live. A sleeping
  // screen suspends every timer on this page — the beep, the spawn scan, the
  // expiry countdown — and the player is holding a dead instrument.
  useScreenAwake(scanEnabled && hasFix);
  useEffect(() => {
    if (hint.band !== "burning") return;

    // KEEPS BEEPING while the player is on it, like a detector. A single
    // announcement was the first design and it is wrong for a cache: the
    // cache has no marker on the scope, so the sound is not an alert that
    // something happened, it is the instrument the player sweeps with. One
    // beep tells you a cache is near; a repeat tells you whether the step you
    // just took was the right one.
    //
    // The first pair fires immediately, then one every 2.5s. Interval, not a
    // per-reading call: hint readings are throttled and irregular, and a
    // sound tied to them stutters.
    const beep = () => {
      let played = playChime("near");
      if (!played) {
        // Coming back from a locked screen, iOS leaves the context suspended
        // and every beep is dropped silently. Resuming needs no gesture once
        // the page is visible again, so the timer can recover on its own
        // rather than waiting for the player to notice and tap.
        unlockAudio();
        played = playChime("near");
      }
      setSilence(played ? null : whySilent());
    };
    beep();
    const id = window.setInterval(beep, 2_500);
    // Stops the moment the band changes or the screen unmounts. Nothing else
    // clears it, which is why leaving the band has to tear the timer down
    // rather than set a flag.
    return () => window.clearInterval(id);
  }, [hint.band]);

  // Announce a drop the player has not been told about yet.
  //
  // Keyed on spawn id rather than on the list length: a list that goes 1 -> 1
  // because one expired and another appeared is a new drop and must sound,
  // while a re-render with the same drop must not. Collecting removes the id
  // from `spawns`, so a re-spawn of the same id would sound again, which is
  // correct — it is a new drop to walk to.
  useEffect(() => {
    const fresh = spawns.filter((s) => !announced.current.has(s.id));
    if (fresh.length === 0) return;
    // Same rule as the band: only count it as announced if it was audible.
    // Otherwise a drop that lands before the first tap is silently marked
    // told-about and never sounds.
    if (!playChime("spawn")) return;
    for (const s of spawns) announced.current.add(s.id);
  }, [spawns, now]);

  const onCollect = useCallback(
    async (spawnId: string) => {
      if (fix === null) return;
      // Synchronously, before the await: iOS only lets audio start from inside
      // the gesture, and the answer arrives long after this tap has returned.
      unlockAudio();
      setCollectingId(spawnId);
      setSpawnError(null);
      setCollectNote(null);
      try {
        const result = await collectSpawn(huntId, spawnId, fix, signer);
        if (result.collected) {
          // Whether the payout was released or held is the interesting fact.
          // The amount is not sent — it is the player's money, and a funnel
          // does not need it.
          trackCoreAction("spawn_collected", {
            held: result.payout.holdReason !== null,
          });
          setSpawns((list) => list.filter((s) => s.id !== spawnId));
          setSelectedSpawnId(null);
          const amount = formatMon(weiOrZero(result.amountMonWei));
          playChime(result.payout.holdReason === null ? "success" : "held");
          setCollectNote(
            result.payout.holdReason === null
              ? { text: tPayout("released", { amount }), tone: "success" }
              : {
                  text: tPayout("held", {
                    amount,
                    reason: result.payout.holdReason,
                  }),
                  tone: "warn",
                },
          );
        } else {
          setSpawnError({ message: spawnReason(result.reason) });
        }
      } catch (e: unknown) {
        // Resolved here rather than keyed, and that is fine: these are set by
        // a deliberate tap and cleared by the next scan, so they cannot sit on
        // screen across a language switch. The 401 above can — it also sets
        // scanStopped, so the effect never runs again to replace it — which is
        // why that one, and only that one, has to carry a key.
        setSpawnError({
          message:
            e instanceof SignerMissingError
              ? tPayout("signerMissing")
              : e instanceof ApiError
                ? e.message
                : tPayout("failed"),
        });
      } finally {
        setCollectingId(null);
        setScanTick((n) => n + 1);
      }
    },
    [fix, huntId, signer],
  );

  // The claim toast is a notification, not a permanent panel: show it, let the
  // player read the amount, then clear it. Held payouts linger a little longer
  // because they carry a reason worth reading.
  useEffect(() => {
    if (collectNote === null) return;
    const id = window.setTimeout(
      () => setCollectNote(null),
      // A successful collect now carries a Share on X button, so it stays
      // long enough to tap it. Held payouts keep their longer reason text.
      collectNote.tone === "success" ? 15_000 : 9_000,
    );
    return () => window.clearTimeout(id);
  }, [collectNote]);

  // A refusal is transient. Leaving it on screen makes the player think it
  // still applies after they have walked somewhere else.
  useEffect(() => {
    if (refusal === null) return;
    const id = window.setTimeout(() => setRefusal(null), 12_000);
    return () => window.clearTimeout(id);
  }, [refusal]);

  const refusalText =
    refusal === null
      ? null
      : {
          title: tRefusal(`${refusal}.title`),
          body: tRefusal(`${refusal}.body`),
        };

  return (
    /* -----------------------------------------------------------------------
       An app shell, not a document.

       Measured on the live screen at 375px: 1054px of content against 629px of
       viewport. Every phone scrolled — the worst offender being the scope,
       which is a square sized to the viewport WIDTH, so a bigger phone made
       the page taller rather than roomier. The claim button, the one control
       that moves money, sat below the fold on every device.

       So the page is now exactly one viewport and never scrolls. Three things
       are pinned — the header, the scope and the claim button — and everything
       whose height depends on the world (the GPS notes, the spawn list, the
       band readout, refusals) lives in a single flexible region that scrolls
       on its own. That fits by construction at any size instead of by an
       arithmetic that the next panel breaks.

       Floor is 360x740. The scope stays the hero at full width there.
    ----------------------------------------------------------------------- */
    <main className="safe-top safe-bottom mx-auto flex h-dvh w-full max-w-md flex-col gap-3 overflow-hidden px-4">
      <header className="flex shrink-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-ink truncate text-lg font-semibold">
            {hunt?.name ?? tHunt("titleFallback")}
          </h1>
          <p className="text-ink-faint font-mono text-[11px] tracking-[0.16em] uppercase">
            {huntActive ? tHunt("live") : tHunt("closed")} ·{" "}
            {compass.heading === null ? tHunt("northUp") : tHunt("headingUp")}
          </p>
        </div>
        {/* The sound toggle and the wallet link. The LANGUAGE pill was tried
            here and the header could not afford it: at 360px it crushed the
            hunt name to "Bús..." and wrapped the status onto three lines,
            costing 25px to save 30. It still lives at the foot of the
            scroller for that reason.
            The sound toggle is a different shape — one glyph in a 44px square
            rather than two text options — so it fits where the pill did not,
            and it belongs next to the other always-on control rather than
            buried under a scroll. */}
        <div className="flex shrink-0 items-center gap-2">
          <SoundToggle compact />
          <Link
            href="/hunt/wallet"
            className="border-hull-line text-ink-dim flex min-h-11 shrink-0 items-center rounded-xl border px-3 font-mono text-xs tracking-widest uppercase"
          >
            {tNav("wallet")}
          </Link>
        </div>
      </header>

      {/* The hero, and still full width on the 360x740 floor: 46dvh is 340px
          there against the 328px the column gives it, so the cap does not
          bind. It binds on something shorter — a small phone in landscape, a
          split view — where a width-square scope would otherwise take the
          whole screen and push the claim button out. */}
      <div className="mx-auto w-full max-w-[min(100%,46dvh)] shrink-0">
        <RadarScope
          headingDeg={compass.heading}
          band={hint.band}
          complete={hint.complete}
          rangeMeters={rangeMeters}
          fix={fix}
          spawns={marks}
          selectedSpawnId={selectedSpawnId}
          onSelectSpawn={setSelectedSpawnId}
          now={now}
        />
      </div>

      {/* The one scrolling region. Everything in here can grow without
          pushing the claim button off the screen. */}
      <div className="relative min-h-0 flex-1 space-y-3 overflow-y-auto">
        {/* Offered whenever there is no heading and the player has not refused.
          Safe on every platform: on iOS it opens the permission prompt, and
          elsewhere it re-subscribes, which is what some Androids need before
          the absolute event starts arriving at all. */}
        {compass.heading === null && !compass.denied ? (
          <button
            onClick={compass.request}
            className="border-hull-line text-ink bg-hull min-h-12 w-full rounded-2xl border-2 px-4 text-sm font-semibold"
          >
            {tGps("compass")}
          </button>
        ) : null}

        {/* Directly under the scope, and above everything else, because these two
          are what explain a dish that looks dead. Buried below the fold — which
          is where they were — a player waiting on a GPS lock sees a black
          circle and concludes the app is broken. Reported from the street. */}
        <FixReadout
          fix={fix}
          status={geo.status}
          // The hook's own MESSAGES map stays English: lib/ has non-UI callers and
          // a status string is data. Only what reaches the screen is translated,
          // and only when the hook had something to say at all.
          message={geo.message === null ? null : tGps(geo.status)}
          maxAccuracyM={maxAccuracyM}
          now={now}
          since={geo.since}
          onRetry={geo.retry}
        />

        <SpawnPanel
          marks={marks}
          now={now}
          selectedId={selectedSpawnId}
          onSelect={setSelectedSpawnId}
          onCollect={(id) => void onCollect(id)}
          collectingId={collectingId}
          scanReason={scanReason}
          stopped={scanStopped}
          error={
            spawnError === null
              ? null
              : "key" in spawnError
                ? tHunt(spawnError.key)
                : spawnError.message
          }
          signingAvailable={signer !== null}
        />

        {/* Caches pay TURBO credit — a discount on a cohort subscription. To a
            player with no TURBO handle linked that is a reward they cannot
            spend, so the band is hidden rather than advertised. Spawns, which
            pay native MON, are unaffected and remain visible to everyone. */}
        {hint.turboLinked ? (
          <BandReadout
            band={hint.band}
            complete={hint.complete}
            cacheless={hint.cacheless}
            remaining={hint.remaining}
            status={hint.status}
            error={hint.error}
          />
        ) : null}

        {refusalText ? (
          <Note tone="warn" title={refusalText.title}>
            {refusalText.body}
          </Note>
        ) : null}

        {claimError ? (
          <Note tone="warn" title={tHunt("claimNotSentTitle")}>
            {claimError}
          </Note>
        ) : null}

        {/* Why the alert was silent, and the tap that fixes it.
            Shown only after an alert has actually been missed, so it never
            nags someone who has heard nothing because nothing has happened. */}
        {silence ? (
          <button
            type="button"
            onClick={() => {
              unlockAudio();
              if (playChime("spawn")) setSilence(null);
              else setSilence(whySilent());
            }}
            className="border-band-hot text-band-hot w-full rounded-xl border px-3 py-3 text-left text-xs"
          >
            {silence === "muted"
              ? tHunt("soundMuted")
              : silence === "no-audio"
                ? tHunt("soundUnavailable")
                : tHunt("soundLocked")}
          </button>
        ) : null}

        <LanguageSwitch className="flex justify-end pb-1" />
      </div>

      {/* Pinned to the bottom of the viewport, outside the scroller.
          This is the only control that moves money, and it was previously
          below the fold on every phone measured — reachable only by scrolling
          past the spawn list, which grows exactly when claiming matters most. */}
      <div className="shrink-0 pb-1">
        <ClaimButton gate={gate} onClaim={() => void onClaim()} />
      </div>

      {/* The encounter. Sits above the scope and below the collect toast, so
          a payout confirmation is never hidden by a sales pitch. */}
      {edition ? (
        <EditionCard
          offer={edition.offer}
          payTo={edition.payTo}
          alreadyHeld={edition.alreadyHeld}
          walletBalanceWei={edition.walletBalanceWei}
          gasBufferWei={edition.gasBufferWei}
          onAnswer={answerEdition}
          pay={payFromPasskey}
        />
      ) : null}

      {/* A claim confirmation must POP UP where the player is looking — pinned to
          the top of the viewport, not buried at the bottom of the scroll where
          the collect result used to render. Auto-dismisses; see the effect. */}
      {collectNote ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed left-1/2 top-4 z-50 w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2"
        >
          <div
            className={`rounded-2xl border-l-4 p-4 shadow-2xl backdrop-blur ${
              collectNote.tone === "success"
                ? "border-spawn bg-hull-2/95"
                : "border-band-hot bg-hull-2/95"
            }`}
          >
            <div
              className={`font-mono text-xs tracking-[0.16em] uppercase ${
                collectNote.tone === "success" ? "text-spawn" : "text-band-hot"
              }`}
            >
              {collectNote.tone === "success"
                ? tPayout("claimed")
                : tPayout("title")}
            </div>
            <div className="text-ink mt-1 text-base leading-snug font-semibold">
              {collectNote.text}
            </div>
            {collectNote.tone === "success" ? (
              <div className="mt-3 flex items-center gap-2">
                <ShareOnX moment="spawn" className="text-spawn" />
                <button
                  type="button"
                  onClick={() => setCollectNote(null)}
                  aria-label={tWallet("close")}
                  className="text-ink-dim min-h-12 shrink-0 rounded-2xl px-3 text-xl"
                >
                  &times;
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Credit, not payment. Somebody walked this ground and judged it safe
          to send strangers down, which is local knowledge no import produces.
          Naming them costs nothing and cannot be farmed — unlike a reward per
          area surveyed, which would pay people to mark the highway walkable. */}
      {hunt?.surveyors && hunt.surveyors.length > 0 ? (
        <Note title={tHunt("surveyedBy")}>
          {hunt.surveyors.map((s) => s.displayName).join(", ")}
        </Note>
      ) : null}

      {huntMissing ? (
        <Note title={tHunt("detailsUnavailableTitle")}>
          {tHunt("detailsUnavailableBody", {
            huntId,
            accuracy: FALLBACK_HUNT.maxAccuracyM,
            cooldown: FALLBACK_HUNT.cooldownSeconds,
          })}
        </Note>
      ) : null}

      {signer === null ? (
        <p className="text-ink-faint px-1 text-center text-xs leading-snug">
          {tHunt("unsignedBuild")}
        </p>
      ) : null}

      {find ? <FindReveal find={find} onDismiss={() => setFind(null)} /> : null}
    </main>
  );
}

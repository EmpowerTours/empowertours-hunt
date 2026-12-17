"use client";

import {
  RealMoneyClosedNotice,
  useRealMoneyAccess,
} from "@/components/cota/RealMoneyAccess";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PerplSunsetNotice } from "@/components/cota/PerplSunsetNotice";
import { PERPL_CLOSED_TO_NEW_ORDERS } from "@/lib/cota/sunset";
import { useLocale } from "next-intl";
import { useAuthSlot } from "@/app/providers";
import {
  Button,
  Disclosure,
  Note,
  Panel,
  Pill,
} from "@/components/ui/primitives";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import { signInAccount, unlockNoteVault } from "@/lib/auth/passkey";
import { openNote, sealNote } from "@/lib/auth/vault-key";
import { newBrowserNonce, signAutonomy } from "@/lib/cota/sign";
import { boundFromRow } from "@/lib/cota/bound";
import {
  explainForwardingError,
  setOrderForwarding,
} from "@/lib/cota/forwarding";
import { refusalText } from "@/lib/cota/denial-text";
import { governsLiveOrders, tradableMarketOf } from "@/lib/cota/active-leash";
import { mayOpen, type DayState, type ProposedOrder } from "@/lib/cota/enforce";
import { leverageX100, usdE6 } from "@/lib/cota/scale";
import { trackCoreAction, trackFeature } from "@/components/analytics/track";
import { scenario, type Quote, type Scenario } from "@/lib/cota/scenario";

// ---------------------------------------------------------------------------
// The hunter-facing trade screen. Shows the signed leash, lets a hunter shape
// an order, and gives the leash's verdict live — the same enforce.ts that the
// server-side agent runs on every real order, so what a hunter sees here is
// what will actually be allowed. Execution (the agent placing the order) is the
// next piece; this is the product surface it plugs into.
// ---------------------------------------------------------------------------

type Lang = "es" | "en";

interface CotaRow {
  id: string;
  venue: string;
  markets: string[];
  maxNotionalUsdE6: string;
  maxLeverageX100: string;
  maxDailyLossUsdE6: string;
  maxTradesPerDay: number;
  notBefore: string;
  notAfter: string;
  digest: string;
  revokedAt: string | null;
  anchorTxHash: string | null;
}

const T = {
  es: {
    title: "Operar",
    lede: "Da forma a una orden. Tu correa firmada decide si se permite — al instante.",
    signIn: "Inicia sesión para operar",
    noCota: "Aún no tienes una correa activa.",
    goSign: "Firmar una correa →",
    leash: "Tu correa",
    market: "Mercado",
    long: "Largo",
    short: "Corto",
    leverage: "Apalancamiento",
    priceTitle: "Precio ahora",
    bid: "Compran a",
    ask: "Venden a",
    mark: "Índice",
    spread: "Horquilla",
    markNote:
      "El índice no es un precio al que puedas operar. Entras pagando el ask y sales cobrando el bid.",
    h24: "24 h",
    priceUnknown: "No se pudo leer el precio de la casa.",
    scenTitle: "Si el precio se mueve",
    scenLede:
      "Aritmética, no pronóstico. Nadie sabe a dónde va el precio; esto es lo que te queda si llega ahí.",
    scenMove: "Mueve",
    scenNet: "Te queda",
    scenOfMargin: "de tu dinero",
    scenEntry: "Entras a",
    scenUnits: "Unidades",
    scenMargin: "Tu dinero",
    scenCost: "Ida y vuelta",
    scenCostNote:
      "Lo que cuesta abrir y cerrar sin que el precio se mueva: la horquilla más las dos comisiones. Empiezas abajo por esto.",
    scenBreakeven: "Empatas si sube",
    scenBreakevenShort: "Empatas si baja",
    scenStop: "Tocas tu tope diario si",
    scenStopNote:
      "Tu propio tope firmado, no una liquidación: Perpl documenta sus márgenes en unidades contradictorias y un precio de liquidación mal leído te diría que estás a salvo.",
    scenNone: "Escribe un tamaño y un apalancamiento para ver los números.",
    scenWorst: "Lo máximo que puedes perder",
    scenWorstShort: "Sin tope — un corto puede perder más de lo que pusiste",
    scenStopNever: "Tu tope diario no se alcanza con este tamaño",
    scenStopNeverNote:
      "El tope firmado es mayor que todo lo que esta operación puede perder, así que no es lo que te protege aquí. Lo que te limita es el tamaño.",
    feeNote:
      "Se cobran comisiones de los dos lados (8.9 pb cada uno, medidos en llenados reales). Si la casa cobra menos, te queda más.",
    allowed: "Dentro de tu correa ✓",
    maxN: "Tamaño máx.",
    maxL: "Apalanc. máx.",
    dayLoss: "Pérdida diaria máx.",
    trades: "Operaciones/día",
    anchored: "Anclada",
    notAnchored: "sin anclar",
    place: "Colocar orden",
    placing: "Colocando…",
    placed: "¡Orden ejecutada! ✓",
    placeAccepted: "Aceptada (aún sin llenar)",
    placeFilledPending:
      "Ejecutada ✓ — Perpl confirmó la operación. El precio llega un instante después, así que se anota en tu registro en la próxima lectura.",
    placeRejected: "Tu correa rechazó esto",
    placeFailed: "Falló la colocación",
    fwdFix: "Activar trading en Perpl",
    fwdFixing: "Activando…",
    fwdFixed: "Trading activado. Vuelve a colocar la orden.",
    reconcile: "Adoptar la posición y continuar",
    reconciling: "Adoptando…",
    reconcileNote:
      "Tu cuenta tiene una posición que este agente no registró — normalmente porque se llenó después de que el socket que la colocó se cerró. Adoptarla la anota al precio de entrada de Perpl y reanuda el trading. La pérdida de hoy se cuenta desde esa entrada.",
    reconciled: "Posición adoptada. Vuelve a colocar la orden.",
    reconcileNothing:
      "No hubo nada que adoptar. Si el bloqueo sigue, la posición ya no existe en la casa y no hay precio honesto que registrar.",
    reconcileFailed: "No se pudo adoptar",
    posTitle: "Tu posición",
    posNone: "Sin posición abierta.",
    posSide: { long: "Largo", short: "Corto" },
    posEntry: "Entrada",
    posMark: "Precio",
    posPnl: "Sin realizar",
    closeAll: "Cerrar todo",
    closeHalf: "Cerrar la mitad",
    closing: "Cerrando…",
    closeAtLoss:
      "Esto realiza una pérdida. Cerrar siempre está permitido — la correa nunca te encierra — pero la pérdida se vuelve real al tocar.",
    closeDone: "Cerrada ✓",
    closeAccepted: "Aceptada — se anota en la próxima lectura.",
    closeFailed: "No se pudo cerrar",
    investTitle: "¿Cuánto quieres invertir?",
    investLede:
      "Elige hacia dónde crees que va el precio y cuánto quieres poner. Abajo verás qué pasaría si sube o si baja.",
    dirUp: "Creo que SUBE",
    dirDown: "Creo que BAJA",
    custom: "Otra cantidad",
    capNote: "Tu correa permite hasta",
    agentSimple: "Que el agente me cuide",
    agentSimpleOff: "Apagado. Nada se mueve sin ti.",
    agentSimpleOn: "Encendido:",
    agentSimpleNote:
      "Encendido, el agente puede CERRAR una posición abierta por ti — nunca abrir una nueva. Para darle más o menos permiso, abre los ajustes avanzados.",
    advanced: "Ajustes avanzados",
    advancedSub:
      "Mercado, apalancamiento, precio, permisos del agente, notas privadas",
    autoTitle: "Agente autónomo",
    autoLede:
      "Permite que el agente actúe sin ti, dentro de esta misma correa. Firmas el permiso; caduca solo.",
    autoOff: "Apagado",
    autoObserve: "Observar",
    autoExit: "Solo salir",
    autoFull: "Completo",
    autoOffNote: "El agente no hace nada sin que tú estés.",
    autoObserveNote:
      "Decide cada minuto y lo anota abajo, pero NO puede operar. Míralo un día y luego decide si lo sueltas.",
    autoExitNote:
      "Puede cerrar con ganancia. Nunca puede abrir, así que no puede aumentar tu exposición.",
    autoFullNote:
      "También puede abrir, dentro de los topes de esta correa. Es lo más que puedes autorizar.",
    autoSigning: "Confirma con tu passkey…",
    autoSaved: "Permiso guardado",
    autoFailed: "No se pudo guardar",
    autoExpires: "Caduca",
    histTitle: "Qué ha decidido el agente",
    histResults: "Y qué han dado esas decisiones →",
    histNone:
      "Todavía no ha decidido nada. Corre cada minuto; concédele permiso y aparecerá aquí.",
    histDry: "simulación",
    histObserved: "observando",
    noteTitle: "Nota privada",
    noteLede:
      "Sellada en tu navegador con una clave derivada de tu passkey — con una sal distinta a la de tu billetera. El servidor guarda texto cifrado que no puede abrir.",
    noteUnlock: "Desbloquear con tu passkey",
    noteUnlocking: "Desbloqueando…",
    notePlaceholder: "Por qué firmaste esta correa, qué esperas del agente…",
    noteSave: "Guardar",
    noteSaving: "Guardando…",
    noteSaved: "Guardada",
    noteClear: "Borrar",
    noteFailed: "No se pudo abrir. ¿La misma cara, el mismo dispositivo?",
    noteNoRecovery:
      "Sin recuperación: si pierdes la passkey, esta nota se pierde para siempre. Ni nosotros podemos leerla.",
    autoDays: "días",
    revoke: "Revocar esta Cota…",
    revokeHint: "Te explica antes de hacer nada.",
    revokeConfirm: "Confirmar: revocar",
    revokeCancel: "Cancelar",
    revokeNote:
      "Revocar detiene TODA orden nueva de inmediato y no se puede deshacer — para volver a operar tendrás que firmar una Cota nueva. Lo que ya esté abierto sigue abierto: qué hacer con esa posición lo decides tú.",
    revoking: "Revocando…",
    revoked: "Cota revocada. No se abrirá nada nuevo.",
    revokeFailed: "No se pudo revocar",
    suggest: "Sugerir con Kimi",
    suggesting: "Kimi pensando…",
    kimiHold: "Kimi no ve nada que valga la pena abrir ahora",
    proposerDown: "Kimi no está disponible ahora",
    freshNote:
      "Vista previa contra un día limpio (0 abierto, 0 perdido). El agente usa tu estado real al ejecutar.",
    back: "Cota",
  },
  en: {
    title: "Trade",
    lede: "Shape an order. Your signed leash decides if it's allowed — instantly.",
    signIn: "Sign in to trade",
    noCota: "You don't have an active leash yet.",
    goSign: "Sign a leash →",
    leash: "Your leash",
    market: "Market",
    long: "Long",
    short: "Short",
    leverage: "Leverage",
    priceTitle: "Price now",
    bid: "Buyers at",
    ask: "Sellers at",
    mark: "Index",
    spread: "Spread",
    markNote:
      "The index is not a price you can trade at. You get in paying the ask and out taking the bid.",
    h24: "24h",
    priceUnknown: "Could not read the venue's price.",
    scenTitle: "If the price moves",
    scenLede:
      "Arithmetic, not a forecast. Nobody knows where the price goes; this is what you keep if it gets there.",
    scenMove: "Move",
    scenNet: "You keep",
    scenOfMargin: "of your money",
    scenEntry: "You enter at",
    scenUnits: "Units",
    scenMargin: "Your money",
    scenCost: "Round trip",
    scenCostNote:
      "What opening and closing costs with the price unchanged: the spread plus both fees. This is why you start behind.",
    scenBreakeven: "Break even if it rises",
    scenBreakevenShort: "Break even if it falls",
    scenStop: "You hit your daily cap if",
    scenStopNote:
      "Your own signed cap, not a liquidation: Perpl documents its margin in contradictory units, and a liquidation price read the wrong way would tell you that you are safe.",
    scenNone: "Enter a size and a leverage to see the numbers.",
    scenWorst: "Most you can lose",
    scenWorstShort: "No ceiling — a short can lose more than you put in",
    scenStopNever: "Your daily cap cannot be hit at this size",
    scenStopNeverNote:
      "The signed cap is larger than everything this trade can lose, so it is not what protects you here. The size is.",
    feeNote:
      "Fees are charged on both sides (8.9 bps each, measured off real fills). If the venue charges less, you keep more.",
    allowed: "Within your leash ✓",
    maxN: "Max size",
    maxL: "Max leverage",
    dayLoss: "Max daily loss",
    trades: "Trades/day",
    anchored: "Anchored",
    notAnchored: "not anchored",
    place: "Place order",
    placing: "Placing…",
    placed: "Order filled! ✓",
    placeAccepted: "Accepted (not filled yet)",
    placeFilledPending:
      "Filled ✓ — Perpl confirmed the trade. The price frame arrives a moment later, so it lands in your ledger on the next read.",
    placeRejected: "Your leash rejected this",
    placeFailed: "Placement failed",
    fwdFix: "Switch trading on at Perpl",
    fwdFixing: "Switching on…",
    fwdFixed: "Trading is on. Place the order again.",
    reconcile: "Adopt the position and continue",
    reconciling: "Adopting…",
    reconcileNote:
      "Your account holds a position this agent never recorded — usually because it filled after the socket that placed it closed. Adopting it records it at Perpl's own entry price and resumes trading. Today's loss is counted from that entry.",
    reconciled: "Position adopted. Place the order again.",
    reconcileNothing:
      "There was nothing to adopt. If it stays blocked, the venue no longer reports that position and there is no honest price to record.",
    reconcileFailed: "Could not adopt",
    posTitle: "Your position",
    posNone: "No open position.",
    posSide: { long: "Long", short: "Short" },
    posEntry: "Entry",
    posMark: "Mark",
    posPnl: "Unrealised",
    closeAll: "Close all",
    closeHalf: "Close half",
    closing: "Closing…",
    closeAtLoss:
      "This realises a loss. Closing is always allowed — the leash never locks you in — but the loss becomes real when you tap.",
    closeDone: "Closed ✓",
    closeAccepted: "Accepted — it lands in your ledger on the next read.",
    closeFailed: "Could not close",
    investTitle: "How much do you want to invest?",
    investLede:
      "Pick which way you think the price is going and how much to put in. Below you will see what happens if it rises or falls.",
    dirUp: "I think it RISES",
    dirDown: "I think it FALLS",
    custom: "Another amount",
    capNote: "Your leash allows up to",
    agentSimple: "Let the agent look after me",
    agentSimpleOff: "Off. Nothing moves without you.",
    agentSimpleOn: "On:",
    agentSimpleNote:
      "On, the agent may CLOSE an open position for you — never open a new one. To give it more or less than that, open the advanced settings.",
    advanced: "Advanced settings",
    advancedSub: "Market, leverage, price, agent permissions, private notes",
    autoTitle: "Autonomous agent",
    autoLede:
      "Let the agent act without you, inside this same leash. You sign the permission; it expires on its own.",
    autoOff: "Off",
    autoObserve: "Observe",
    autoExit: "Exit only",
    autoFull: "Full",
    autoOffNote: "The agent does nothing unless you are here.",
    autoObserveNote:
      "It decides every minute and writes it down below, but CANNOT trade. Watch it for a day, then decide whether to let it act.",
    autoExitNote:
      "It can close in profit. It can never open, so it cannot increase your exposure.",
    autoFullNote:
      "It can also open, within this leash's ceilings. This is the most you can authorise.",
    autoSigning: "Confirm with your passkey…",
    autoSaved: "Permission saved",
    autoFailed: "Could not save",
    autoExpires: "Expires",
    histTitle: "What the agent has decided",
    histResults: "And what those decisions made →",
    histNone:
      "No decisions yet. It runs every minute — grant it permission and they appear here.",
    histDry: "dry run",
    histObserved: "observed",
    noteTitle: "Private note",
    noteLede:
      "Sealed in your browser with a key derived from your passkey — under a different salt from your wallet. The server stores ciphertext it cannot open.",
    noteUnlock: "Unlock with your passkey",
    noteUnlocking: "Unlocking…",
    notePlaceholder: "Why you signed this leash, what you expect of the agent…",
    noteSave: "Save",
    noteSaving: "Saving…",
    noteSaved: "Saved",
    noteClear: "Clear",
    noteFailed: "Could not open. Same face, same device?",
    noteNoRecovery:
      "No recovery: lose the passkey and this note is gone for good. We cannot read it either.",
    autoDays: "days",
    revoke: "Revoke this Cota…",
    revokeHint: "Explains first — nothing happens on this tap.",
    revokeConfirm: "Confirm: revoke",
    revokeCancel: "Cancel",
    revokeNote:
      "Revoking stops ALL new orders immediately and cannot be undone — you'd need to sign a new Cota to trade again. Anything already open stays open: what to do with that position is your call.",
    revoking: "Revoking…",
    revoked: "Cota revoked. Nothing new will open.",
    revokeFailed: "Could not revoke",
    suggest: "Suggest with Kimi",
    suggesting: "Kimi thinking…",
    // Not "holding": this screen previews against a clean day, so the model is
    // always told the account is flat. There is nothing to hold, and the
    // Spanish ("esperar") has been saying so correctly all along.
    kimiHold: "Kimi sees nothing worth opening right now",
    proposerDown: "Kimi is unavailable right now",
    freshNote:
      "Previewed against a clean day (0 open, 0 lost). The agent uses your real state when it executes.",
    back: "Cota",
  },
} as const;

// Preview only: a clean day. The real day-state (open notional, loss, trades)
// is the agent's to read at execution, and enforce.ts judges it there.
const FRESH_DAY: DayState = {
  tradesToday: 0,
  lossTodayUsdE6: 0n,
  openNotionalUsdE6: 0n,
};

/**
 * A 24h shape, not a chart. Twelve CoinGecko closes with no axes and no
 * numbers, because it exists to say "this has been moving / this has been
 * flat" and anything more precise would invite reading a trend into a dozen
 * points. Renders nothing at all rather than a flat line when there is no
 * series — an absent history must never look like a still market.
 */
/**
 * The name of each autonomy mode, for the one-line summary under the switch.
 *
 * Reads from the same strings the four-mode picker uses, so a mode cannot end
 * up described one way in the summary and another in the control that sets it.
 */
const AUTONOMY_LABEL: Record<
  "off" | "observe" | "exit_only" | "full",
  (t: (typeof T)["es"] | (typeof T)["en"]) => string
> = {
  off: (t) => t.autoOff,
  observe: (t) => t.autoObserve,
  exit_only: (t) => t.autoExit,
  full: (t) => t.autoFull,
};

function Sparkline({ closes }: { closes: number[] }) {
  if (closes.length < 2) return null;
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const span = hi - lo || 1;
  const pts = closes
    .map((c, i) => {
      const x = (i / (closes.length - 1)) * 100;
      const y = 24 - ((c - lo) / span) * 22 - 1;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const up = closes[closes.length - 1]! >= closes[0]!;
  return (
    <svg
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      className="mt-2 h-8 w-full"
      aria-hidden="true"
    >
      <polyline
        points={pts}
        fill="none"
        stroke={up ? "#4ade80" : "#f87171"}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export default function TradePage() {
  const lang: Lang = useLocale() === "es" ? "es" : "en";
  // Founder-only real money (lib/cota/real-money.ts). Opening, Kimi, autonomy
  // grants and forwarding are disabled when closed; close and revoke are not.
  const realMoney = useRealMoneyAccess();
  const t = T[lang];
  const auth = useAuthSlot();

  const [cota, setCota] = useState<CotaRow | null | undefined>(undefined);
  const [side, setSide] = useState<"long" | "short">("long");
  const [notional, setNotional] = useState("3");
  const [lev, setLev] = useState("1");
  const [market, setMarket] = useState<string | null>(null);
  // Captured once (state initializer is allowed to be impure); keeps the
  // verdict useMemo pure. A preview doesn't need second-precision "now".
  const [now] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  const [kimiBusy, setKimiBusy] = useState(false);
  const [kimiNote, setKimiNote] = useState<string | null>(null);
  const [placePhase, setPlacePhase] = useState<
    "idle" | "placing" | "done" | "error"
  >("idle");
  const [placeMsg, setPlaceMsg] = useState<string | null>(null);
  // The one refusal the hunter can clear themselves, so it is held apart from
  // the message: forwarding is off on their Perpl account and switching it on
  // is a transaction from their own wallet. See lib/cota/forwarding.ts.
  const [forwardingOff, setForwardingOff] = useState(false);
  const [fwdBusy, setFwdBusy] = useState(false);
  // The other refusal a hunter can clear: the venue holds size the fill ledger
  // never saw. Only offered when the server says it is adoptable — a position
  // the venue no longer prices cannot be, and pretending otherwise would send
  // the hunter to a button that can only fail.
  // The open position, read from the venue (not the ledger, which can be a read
  // behind). It is what the Close controls act on and what decides their side.
  const [position, setPosition] = useState<{
    side: "long" | "short";
    signedSize: number;
    entryUsd: number | null;
    leverageX: number;
    notionalUsd: number;
    unrealisedUsd: number | null;
  } | null>(null);
  const [posMark, setPosMark] = useState<number | null>(null);
  // The book for the market being sized, polled. The order form showed no
  // price at all before this: a hunter chose a dollar size with nothing on
  // screen saying what the thing cost or what spread they would cross.
  const [quote, setQuote] = useState<
    | (Quote & {
        spreadBps: number | null;
        history: { closes: number[]; changePct: number | null } | null;
      })
    | null
  >(null);
  const [quoteFailed, setQuoteFailed] = useState(false);

  const [autonomy, setAutonomy] = useState<
    "off" | "observe" | "exit_only" | "full"
  >("off");
  const [autonomyUntil, setAutonomyUntil] = useState<string | null>(null);
  const [history, setHistory] = useState<
    {
      id: string;
      act: string;
      why: string;
      dryRun: boolean;
      at: string;
      detail?: {
        netUsd?: number;
        netBps?: number;
        observed?: boolean;
        [k: string]: unknown;
      } | null;
    }[]
  >([]);
  const [noteKey, setNoteKey] = useState<CryptoKey | null>(null);
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMsg, setNoteMsg] = useState<string | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoMsg, setAutoMsg] = useState<string | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeMsg, setCloseMsg] = useState<string | null>(null);
  const [unreconciled, setUnreconciled] = useState(false);
  // Revoking is irreversible, so it takes two taps: the first arms it, the
  // second does it. A hunter must not be able to end their own authorisation
  // with a mis-tap.
  const [revokeArmed, setRevokeArmed] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [reconBusy, setReconBusy] = useState(false);

  useEffect(() => {
    if (auth.status !== "signed-in") return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/cota");
        if (!res.ok) {
          if (live) setCota(null);
          return;
        }
        const body = (await res.json()) as { cotas?: CotaRow[] };
        // The rule lives in lib/cota/active-leash.ts so this page and the
        // trade route cannot drift into disagreeing about which leash is live.
        const active = (body.cotas ?? []).find(governsLiveOrders);
        if (live) {
          setCota(active ?? null);
          // And trade the reachable market it names, not merely its first: a
          // leash naming ["BTC","MON"] is usable, but only for MON.
          setMarket(active ? tradableMarketOf(active) : null);
        }
      } catch {
        if (live) setCota(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [auth.status]);

  const bound = useMemo(() => (cota ? boundFromRow(cota) : null), [cota]);

  // The leash verdict for the current inputs, computed by the very code the
  // agent enforces with.
  const decision = useMemo(() => {
    if (!bound || !market) return null;
    let order: ProposedOrder;
    try {
      order = {
        venue: bound.venue,
        market,
        notionalUsdE6: usdE6(Number(notional || "0"), "notional"),
        leverageX100: leverageX100(Number(lev || "0"), "leverage"),
      };
    } catch {
      return null; // off-grid / unparseable input
    }
    return mayOpen(bound, FRESH_DAY, order, now);
  }, [bound, market, notional, lev, now]);

  const human = (e6: string) => (Number(e6) / 1e6).toString();

  /**
   * Amounts offered as one-tap chips.
   *
   * Filtered to what the signed leash would actually allow, so a chip never
   * produces a refusal: offering $50 to someone whose leash caps at $25 teaches
   * them only that the buttons lie. When the cap is below the smallest step the
   * cap itself is the single chip, which is both the largest and the only
   * legal amount.
   */
  const presets = useMemo(() => {
    if (!cota) return [];
    const cap = Number(cota.maxNotionalUsdE6) / 1e6;
    const under = [1, 5, 10, 25, 50, 100].filter((a) => a <= cap);
    // Math.floor, not round: rounding up would hand back the refusal this
    // whole function exists to avoid.
    return under.length > 0 ? under : [Math.floor(cap * 100) / 100];
  }, [cota]);

  // Kimi proposes; the SAME leash gate judges it. Fills the form from the
  // suggestion — the verdict re-computes from the filled inputs.
  async function suggest() {
    setKimiBusy(true);
    setKimiNote(null);
    try {
      const res = await fetch("/api/cota/propose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(cota ? { digest: cota.digest } : {}),
      });
      const body = (await res.json()) as {
        proposal?: {
          action: string;
          market?: string;
          side?: "long" | "short";
          notionalUsd?: number;
          leverage?: number;
          rationale?: string;
        };
        error?: string;
        detail?: string;
      };
      if (!res.ok || !body.proposal) {
        // `detail` carries the upstream reason — an expired key, a model the
        // account cannot call, a billing suspension. Dropping it once cost a
        // night of debugging against a screen that only said "unavailable".
        setKimiNote(
          [body.error, body.detail].filter(Boolean).join(" — ") ||
            t.proposerDown,
        );
        return;
      }
      const pr = body.proposal;
      if (
        pr.action === "open" &&
        pr.market &&
        pr.notionalUsd != null &&
        pr.leverage != null
      ) {
        setMarket(pr.market);
        if (pr.side) setSide(pr.side);
        setNotional(String(pr.notionalUsd));
        setLev(String(pr.leverage));
        setKimiNote(pr.rationale ?? null);
      } else {
        setKimiNote(
          pr.rationale ? `${t.kimiHold}: ${pr.rationale}` : t.kimiHold,
        );
      }
    } catch {
      setKimiNote(t.proposerDown);
    } finally {
      setKimiBusy(false);
    }
  }

  // Switch order forwarding on for this hunter's Perpl account. Nothing about
  // the order is retried here — the hunter places again, and sees the real
  // result of the same order they already approved.
  async function enableForwarding() {
    setFwdBusy(true);
    try {
      const { account } = await signInAccount();
      await setOrderForwarding(account, true);
      setForwardingOff(false);
      setPlaceMsg(t.fwdFixed);
      setPlacePhase("idle");
    } catch (e) {
      setPlaceMsg(explainForwardingError(e, lang));
    } finally {
      setFwdBusy(false);
    }
  }

  // Adopt a position the ledger never recorded, at the venue's entry price.
  // Deliberately a separate tap from placing: it is the hunter taking on size
  // the agent cannot vouch for, and it must not ride along inside a retry.
  async function reconcile() {
    setReconBusy(true);
    try {
      const res = await fetch("/api/cota/reconcile", { method: "POST" });
      const body = (await res.json()) as {
        adopted?: { sizeUnits: number }[];
        error?: string;
      };
      if (!res.ok) {
        setPlaceMsg(`${t.reconcileFailed}: ${body.error ?? ""}`.trim());
        return;
      }
      if ((body.adopted?.length ?? 0) === 0) {
        setPlaceMsg(t.reconcileNothing);
        return;
      }
      setUnreconciled(false);
      setPlaceMsg(t.reconciled);
      setPlacePhase("idle");
    } catch {
      setPlaceMsg(t.reconcileFailed);
    } finally {
      setReconBusy(false);
    }
  }

  // Withdraw the leash. Stops anything new from opening; the open position and
  // the enrolled key are both left alone, because closing a position to tidy up
  // an authorisation would be deciding for the hunter at the market's price.
  async function revoke() {
    if (!cota?.digest) return;
    setRevokeBusy(true);
    try {
      const res = await fetch("/api/cota/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ digest: cota.digest }),
      });
      const body = (await res.json()) as { revoked?: boolean; error?: string };
      if (!res.ok || !body.revoked) {
        setPlaceMsg(`${t.revokeFailed}: ${body.error ?? ""}`.trim());
        return;
      }
      setRevokeArmed(false);
      setPlaceMsg(t.revoked);
      setPlacePhase("idle");
      // The leash the page was holding is no longer active, and the server will
      // not find it either. Drop it rather than keep offering a Place button
      // whose order can only be refused.
      setCota(null);
      setMarket(null);
    } catch {
      setPlaceMsg(t.revokeFailed);
    } finally {
      setRevokeBusy(false);
    }
  }

  // Place the (leash-approved) order. The server route re-runs the gate before
  // it touches the venue; this button is only enabled when the preview allows.
  async function place() {
    if (!market) return;
    setPlacePhase("placing");
    setPlaceMsg(null);
    setForwardingOff(false);
    setUnreconciled(false);
    try {
      const res = await fetch("/api/cota/trade", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          digest: cota?.digest,
          market,
          side,
          targetNotionalUsd: Number(notional || "0"),
          leverageX: Number(lev || "0"),
        }),
      });
      const body = (await res.json()) as {
        allowed?: boolean;
        filled?: boolean;
        accepted?: boolean;
        reason?: string;
        detail?: string;
        error?: string;
        code?: number;
        reconcilable?: boolean;
        venue?: {
          statusName?: string;
          reasonName?: string;
          failureName?: string | null;
          filledScaled?: number;
          originalScaled?: number;
          /** Size changed hands; the mt 25 with the price is still in flight. */
          expectsFill?: boolean;
        } | null;
      };
      if (!res.ok) {
        setPlaceMsg(body.error ?? t.placeFailed);
        setPlacePhase("error");
      } else if (body.allowed === false) {
        setPlaceMsg(
          (body.reason ? refusalText(body.reason, lang) : null) ??
            body.detail ??
            t.placeRejected,
        );
        if (body.reason === "forwarding_disabled") setForwardingOff(true);
        if (body.reason === "loss_unverifiable" && body.reconcilable)
          setUnreconciled(true);
        setPlacePhase("error");
      } else if (body.filled) {
        setPlaceMsg(t.placed);
        setPlacePhase("done");
        // Market and side are categorical. Size, price and notional are the
        // hunter's money and are deliberately absent — a funnel does not need
        // them and track.ts will not carry them.
        trackCoreAction("order_placed", { market, side, filled: true });
      } else if (body.accepted) {
        // "Accepted (not filled yet)" on its own is what every silent failure
        // looked like. When the venue said what became of the order, say that
        // instead — its own status and reason, unparaphrased.
        //
        // And when what it said is that the order TRADED, do not lead with "not
        // filled yet". `expectsFill` means size changed hands and only the price
        // frame is still in flight; the two halves of
        // "Accepted (not filled yet) — Filled: TakerOrderFilled" contradicted
        // each other, and the half that was right was the venue's.
        const v = body.venue;
        const head = v?.expectsFill ? t.placeFilledPending : t.placeAccepted;
        setPlaceMsg(
          v?.statusName
            ? `${head} — ${v.statusName}: ${v.reasonName ?? "?"}${v.failureName ? ` (${v.failureName})` : ""}`
            : head,
        );
        setPlacePhase("done");
        trackCoreAction("order_placed", { market, side, filled: false });
      } else {
        // The leash allowed it and the VENUE refused. `error` carries the real
        // reason — OrderForwardingNotAllowed is the one to expect on a fresh
        // account, and the gateway returns code 0 while the chain rejects, so
        // without this it reads as an ordinary non-fill. Never swallow it.
        setPlaceMsg(
          body.error
            ? `${t.placeFailed}: ${body.error}`
            : body.code != null
              ? `${t.placeFailed} (code ${body.code})`
              : t.placeFailed,
        );
        setPlacePhase("error");
      }
    } catch {
      setPlaceMsg(t.placeFailed);
      setPlacePhase("error");
    }
  }

  // What the SERVER reads, not what we last sent. A grant that stores cleanly
  // and fails verification on read is a grant that silently never works, so the
  // toggle shows the reader's answer.
  const cotaDigest = cota?.digest ?? null;
  const refreshAutonomy = useCallback(async () => {
    if (!cotaDigest) return;
    try {
      const res = await fetch(
        `/api/cota/autonomy?digest=${encodeURIComponent(cotaDigest)}`,
      );
      if (!res.ok) return;
      const body = (await res.json()) as {
        mode?: "off" | "observe" | "exit_only" | "full";
        notAfter?: string | null;
      };
      setAutonomy(body.mode ?? "off");
      setAutonomyUntil(body.notAfter ?? null);
    } catch {
      // Leave the last known answer rather than showing "off" on a failed
      // fetch: telling someone the agent is off when it is running is the one
      // wrong answer here that matters.
    }
  }, [cotaDigest]);

  // Polled slowly as well as read once, so a grant that lapses while the page
  // is open stops showing as active. Same shape as the position poll, which is
  // the pattern that satisfies the compiler here.
  useEffect(() => {
    let live = true;
    const tick = () => {
      if (live) void refreshAutonomy();
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [refreshAutonomy]);

  /** Grant or withdraw. Only a grant is signed — see signAutonomy. */
  const setAutonomyMode = useCallback(
    async (mode: "off" | "observe" | "exit_only" | "full") => {
      if (!cotaDigest) return;
      setAutoBusy(true);
      setAutoMsg(null);
      try {
        let body: Record<string, unknown> = { digest: cotaDigest, mode };
        if (mode !== "off") {
          // Thirty days, and the grant lapses on its own. Permission to run
          // unattended should not be open-ended just because the leash is.
          const notAfter = Math.floor(Date.now() / 1000) + 30 * 86_400;
          const nonce = newBrowserNonce();
          setAutoMsg(t.autoSigning);
          const signature = await signAutonomy({
            cotaDigest: cotaDigest as `0x${string}`,
            mode,
            notAfter: BigInt(notAfter),
            nonce,
          });
          body = { ...body, signature, nonce, notAfter };
        }
        const res = await fetch("/api/cota/autonomy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const out = (await res.json()) as { error?: string };
        setAutoMsg(res.ok ? t.autoSaved : (out.error ?? t.autoFailed));
        // The MODE is the interesting fact — how much rope the agent was
        // given — and it is one of four fixed strings.
        if (res.ok) trackFeature("autonomy_granted", { mode });
      } catch {
        setAutoMsg(t.autoFailed);
      } finally {
        setAutoBusy(false);
        void refreshAutonomy();
      }
    },
    [cotaDigest, refreshAutonomy, t],
  );

  /**
   * Unlock and load in one gesture. Two prompts to read your own note would be
   * one too many, and the ceremony IS the authorisation — there is nothing to
   * authorise separately.
   */
  const unlockNotes = useCallback(async () => {
    if (!cotaDigest) return;
    setNoteBusy(true);
    setNoteMsg(null);
    try {
      const key = await unlockNoteVault();
      setNoteKey(key);
      const res = await fetch(
        `/api/cota/note?digest=${encodeURIComponent(cotaDigest)}`,
      );
      const body = (await res.json()) as {
        note?: { iv: string; ciphertext: string } | null;
      };
      if (body.note) {
        // A note that will not open is NOT shown as empty. Blanking it would
        // invite the hunter to type over something they cannot see and destroy
        // what was there.
        setNoteText(await openNote(key, body.note, cotaDigest));
      }
    } catch {
      setNoteKey(null);
      setNoteMsg(t.noteFailed);
    } finally {
      setNoteBusy(false);
    }
  }, [cotaDigest, t]);

  const saveNote = useCallback(async () => {
    if (!cotaDigest || !noteKey) return;
    setNoteBusy(true);
    setNoteMsg(null);
    try {
      if (noteText.trim() === "") {
        await fetch(`/api/cota/note?digest=${encodeURIComponent(cotaDigest)}`, {
          method: "DELETE",
        });
      } else {
        const sealed = await sealNote(noteKey, noteText, cotaDigest);
        await fetch("/api/cota/note", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ digest: cotaDigest, ...sealed }),
        });
      }
      setNoteMsg(t.noteSaved);
    } catch {
      setNoteMsg(t.noteFailed);
    } finally {
      setNoteBusy(false);
    }
  }, [cotaDigest, noteKey, noteText, t]);

  const refreshHistory = useCallback(async () => {
    if (!cotaDigest) return;
    try {
      const res = await fetch(
        `/api/cota/agent/history?digest=${encodeURIComponent(cotaDigest)}&limit=20`,
      );
      if (!res.ok) return;
      const body = (await res.json()) as { decisions?: typeof history };
      setHistory(body.decisions ?? []);
    } catch {
      // Keep whatever was last shown. An empty list on a failed fetch reads as
      // "your agent has done nothing", which is a different and alarming claim.
    }
  }, [cotaDigest]);

  useEffect(() => {
    let live = true;
    const tick = () => {
      if (live) void refreshHistory();
    };
    tick();
    const id = setInterval(tick, 20_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [refreshHistory]);

  const refreshQuote = useCallback(async () => {
    if (!market) return;
    try {
      const res = await fetch(
        `/api/cota/quote?market=${encodeURIComponent(market)}`,
      );
      if (!res.ok) {
        setQuoteFailed(true);
        return;
      }
      const b = (await res.json()) as {
        markUsd: number | null;
        bidUsd: number | null;
        askUsd: number | null;
        spreadBps: number | null;
        history: { closes: number[]; changePct: number | null } | null;
      };
      // Both sides or nothing. A half-read book cannot price an entry, and
      // showing one side invites the eye to fill in the other.
      if (b.bidUsd === null || b.askUsd === null) {
        setQuoteFailed(true);
        return;
      }
      setQuoteFailed(false);
      setQuote({
        markUsd: b.markUsd ?? 0,
        bidUsd: b.bidUsd,
        askUsd: b.askUsd,
        spreadBps: b.spreadBps,
        history: b.history,
      });
    } catch {
      setQuoteFailed(true);
    }
  }, [market]);

  useEffect(() => {
    let live = true;
    const tick = () => {
      if (live) void refreshQuote();
    };
    tick();
    const id = setInterval(tick, 8000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [refreshQuote]);

  // Pure arithmetic over the current form, recomputed as either moves. Nothing
  // here predicts anything: it answers "what do I keep at price X".
  const scen: Scenario | null = useMemo(() => {
    if (!quote || !cota) return null;
    return scenario(
      {
        side,
        notionalUsd: Number(notional || "0"),
        leverageX: Number(lev || "0"),
      },
      quote,
      { maxDailyLossUsd: Number(cota.maxDailyLossUsdE6) / 1e6 },
    );
  }, [quote, cota, side, notional, lev]);

  const refreshPosition = useCallback(async () => {
    if (!market) return;
    try {
      const res = await fetch(
        `/api/cota/close?market=${encodeURIComponent(market)}`,
      );
      if (!res.ok) return;
      const body = (await res.json()) as {
        position?: typeof position;
        markUsd?: number;
      };
      setPosition(body.position ?? null);
      setPosMark(body.markUsd ?? null);
    } catch {
      // A position we could not read is shown as unknown, never as flat:
      // rendering "no position" on a failed fetch would tell a hunter they are
      // out when they are not.
    }
  }, [market]);

  // Polled, not read once: the mark moves, and an unrealised PnL that is stale
  // is worse than none — it is the number a hunter decides to close on. The
  // `live` flag stops a reply from a market they have switched away from
  // landing on the new one.
  useEffect(() => {
    let live = true;
    const tick = () => {
      if (live) void refreshPosition();
    };
    tick();
    const id = setInterval(tick, 10000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [refreshPosition]);

  // Reduce or close. Deliberately not routed through the leash preview above:
  // the preview gates OPENS, and a reduce is not gated. See mayReduce.
  async function close(fraction: 1 | 0.5) {
    if (!market || !position) return;
    setCloseBusy(true);
    setCloseMsg(null);
    try {
      const res = await fetch("/api/cota/close", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          market,
          // The INTENT, never a unit count. This page's copy of the position
          // is up to a poll old, so half of it may not be half of what is open
          // by the time the request lands. The server resolves the share
          // against the position it reads in the same breath as acting on it.
          ...(fraction === 1 ? {} : { fraction }),
        }),
      });
      const body = (await res.json()) as {
        allowed?: boolean;
        reason?: string;
        filled?: boolean;
        accepted?: boolean;
        error?: string;
        venue?: { statusName?: string; reasonName?: string } | null;
      };
      if (!res.ok) {
        setCloseMsg(body.error ?? t.closeFailed);
      } else if (body.allowed === false) {
        setCloseMsg(
          (body.reason ? refusalText(body.reason, lang) : null) ??
            t.closeFailed,
        );
      } else if (body.filled) {
        setCloseMsg(t.closeDone);
        // `full` distinguishes closing out from trimming. The realised PnL is
        // deliberately not sent — it is the hunter's money, and /cota/history
        // is where they read it.
        trackCoreAction("position_closed", {
          market,
          full: fraction === 1,
          filled: true,
        });
      } else {
        const v = body.venue;
        setCloseMsg(
          v?.statusName
            ? `${t.closeAccepted} — ${v.statusName}: ${v.reasonName ?? "?"}`
            : t.closeAccepted,
        );
        trackCoreAction("position_closed", {
          market,
          full: fraction === 1,
          filled: false,
        });
      }
    } catch {
      setCloseMsg(t.closeFailed);
    } finally {
      setCloseBusy(false);
      void refreshPosition();
    }
  }

  return (
    <main className="safe-top safe-bottom text-ink mx-auto flex min-h-dvh max-w-md flex-col gap-4 px-4 py-6">
      <a href="/cota" className="text-ink-dim w-fit text-sm hover:underline">
        ← {t.back}
      </a>
      {PERPL_CLOSED_TO_NEW_ORDERS ? <PerplSunsetNotice lang={lang} /> : null}
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t.title}</h1>
          <p className="text-ink-dim mt-1 text-sm">{t.lede}</p>
        </div>
        <LanguageSwitch className="shrink-0" />
      </header>

      {realMoney === "closed" && <RealMoneyClosedNotice />}

      {auth.status !== "signed-in" ? (
        <Panel className="space-y-3">
          <SignInPrompt label={t.signIn} />
        </Panel>
      ) : cota === undefined ? (
        <Panel>
          <p className="text-ink-dim text-sm">…</p>
        </Panel>
      ) : cota === null ? (
        <Panel className="space-y-3">
          <p className="text-ink text-sm">{t.noCota}</p>
          <a
            href="/cota"
            className="bg-phosphor text-void inline-flex min-h-12 items-center justify-center rounded-2xl px-5 text-sm font-semibold"
          >
            {t.goSign}
          </a>
        </Panel>
      ) : (
        <>
          {/* AMOUNT FIRST, IN PLAIN WORDS.
              A tester opened the old version of this screen and wrote "y aquí
              le doy en firmar o qué hago? no sé que significa nada" — and they
              were right. What they met was a market picker, an order book, a
              leverage field and ten panels, with the one button that actually
              does something below all of it, so the only button they could see
              was the one that revokes their leash.

              So this asks the only two questions a newcomer can answer — which
              way, and how much — and everything that needs a trader's
              vocabulary moved into the disclosure at the bottom. Long and short
              are still named underneath the plain phrasing: the point is to be
              learnable, not to hide the words they will meet everywhere else. */}
          <Panel className="space-y-3">
            <div>
              <p className="text-ink font-semibold">{t.investTitle}</p>
              <p className="text-ink-faint mt-1 text-xs">{t.investLede}</p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(["long", "short"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSide(s)}
                  className={`min-h-14 rounded-xl border-2 px-2 text-sm font-semibold ${
                    side === s
                      ? "border-phosphor text-phosphor"
                      : "border-hull-line text-ink-dim"
                  }`}
                >
                  {s === "long" ? t.dirUp : t.dirDown}
                  <span className="mt-0.5 block text-[11px] font-normal opacity-70">
                    {s === "long" ? t.long : t.short}
                  </span>
                </button>
              ))}
            </div>

            {/* Preset amounts, capped by the leash the hunter already signed.
                An amount the leash would refuse is not offered as a chip —
                a tap that produces a refusal teaches nothing except that the
                product is broken. */}
            <div className="flex flex-wrap gap-2">
              {presets.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setNotional(String(amt))}
                  className={`min-h-11 min-w-16 rounded-xl border-2 px-3 font-mono text-sm ${
                    Number(notional) === amt
                      ? "border-phosphor text-phosphor"
                      : "border-hull-line text-ink-dim"
                  }`}
                >
                  ${amt}
                </button>
              ))}
            </div>

            <div>
              <label className="text-ink-faint block text-[11px] tracking-wide uppercase">
                {t.custom}
              </label>
              <input
                inputMode="decimal"
                value={notional}
                onChange={(e) =>
                  setNotional(e.target.value.replace(/[^0-9.]/g, ""))
                }
                className="border-hull-line text-ink mt-1 w-full rounded-xl border-2 bg-transparent px-3 py-2 font-mono"
              />
              <p className="text-ink-faint mt-1 text-[11px]">
                {t.capNote} ${human(cota.maxNotionalUsdE6)}
              </p>
            </div>
          </Panel>

          {/* What the size above is actually worth at a price. Arithmetic
              only — see lib/cota/scenario.ts. Nothing here ranks or weights an
              outcome, because nothing knows which one happens. */}
          <Panel className="space-y-3">
            <div>
              <p className="text-ink-dim text-xs tracking-wide uppercase">
                {t.scenTitle}
              </p>
              <p className="text-ink-faint mt-1 text-xs leading-snug">
                {t.scenLede}
              </p>
            </div>

            {scen === null ? (
              <p className="text-ink-faint text-xs">
                {quoteFailed ? t.priceUnknown : t.scenNone}
              </p>
            ) : (
              <>
                <dl className="text-ink-dim grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs">
                  <div className="flex justify-between">
                    <dt>{t.scenEntry}</dt>
                    <dd className="text-ink">
                      ${scen.entryPriceUsd.toFixed(6)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>{t.scenUnits}</dt>
                    <dd className="text-ink">{scen.units.toFixed(0)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>{t.scenMargin}</dt>
                    <dd className="text-ink">${scen.marginUsd.toFixed(2)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>{t.scenCost}</dt>
                    <dd className="text-alert">
                      −${scen.roundTripCostUsd.toFixed(4)}
                    </dd>
                  </div>
                </dl>
                <p className="text-ink-faint text-[11px] leading-snug">
                  {t.scenCostNote}
                </p>

                <table className="w-full font-mono text-xs">
                  <thead>
                    <tr className="text-ink-faint text-[10px] tracking-widest uppercase">
                      <th className="py-1 text-left font-normal">
                        {t.scenMove}
                      </th>
                      <th className="py-1 text-right font-normal">
                        {t.scenNet}
                      </th>
                      <th className="py-1 text-right font-normal">
                        {t.scenOfMargin}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {scen.rows.map((r) => (
                      <tr
                        key={r.movePct}
                        className="border-hull-line/50 border-t"
                      >
                        <td
                          className={`py-1.5 ${
                            r.movePct === 0 ? "text-ink" : "text-ink-dim"
                          }`}
                        >
                          {r.movePct > 0 ? "+" : ""}
                          {r.movePct}%
                        </td>
                        <td
                          className={`py-1.5 text-right ${
                            r.netUsd >= 0 ? "text-phosphor" : "text-alert"
                          }`}
                        >
                          {r.netUsd < 0 ? "−" : "+"}$
                          {Math.abs(r.netUsd).toFixed(4)}
                        </td>
                        <td
                          className={`py-1.5 text-right ${
                            r.netUsd >= 0 ? "text-phosphor" : "text-alert"
                          }`}
                        >
                          {r.netPctOfMargin < 0 ? "−" : "+"}
                          {Math.abs(r.netPctOfMargin).toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="border-hull-line space-y-1 border-t pt-2">
                  <div className="text-ink-dim flex justify-between font-mono text-xs">
                    <span>
                      {side === "long" ? t.scenBreakeven : t.scenBreakevenShort}
                    </span>
                    <span className="text-ink">
                      {Math.abs(scen.breakevenMovePct).toFixed(2)}%
                    </span>
                  </div>
                  {/* Null is unbounded, never zero: a short can lose more than
                      was put in, and a number here would deny it. It gets its
                      own line because it is a sentence, not a value. */}
                  {scen.worstCaseUsd === null ? (
                    <p className="text-alert font-mono text-xs leading-snug">
                      {t.scenWorstShort}
                    </p>
                  ) : (
                    <div className="text-ink-dim flex justify-between font-mono text-xs">
                      <span>{t.scenWorst}</span>
                      <span className="text-alert">
                        −${Math.abs(scen.worstCaseUsd).toFixed(2)}
                      </span>
                    </div>
                  )}
                  {scen.leashStopUnreachable ? (
                    <>
                      <div className="text-ink-dim font-mono text-xs">
                        {t.scenStopNever}
                      </div>
                      <p className="text-ink-faint text-[11px] leading-snug">
                        {t.scenStopNeverNote}
                      </p>
                    </>
                  ) : scen.leashStopMovePct !== null ? (
                    <>
                      <div className="text-ink-dim flex justify-between font-mono text-xs">
                        <span>{t.scenStop}</span>
                        <span className="text-alert">
                          {scen.leashStopMovePct > 0 ? "+" : "−"}
                          {Math.abs(scen.leashStopMovePct).toFixed(2)}%
                        </span>
                      </div>
                      <p className="text-ink-faint text-[11px] leading-snug">
                        {t.scenStopNote}
                      </p>
                    </>
                  ) : null}
                </div>
                <p className="text-ink-faint text-[11px] leading-snug">
                  {t.feeNote}
                </p>
              </>
            )}
          </Panel>

          {/* The action, directly under the outcomes it refers to.
              It used to be the last element on the page, below the leash, the
              book, the scenarios, the AI suggestion, the agent's four
              permission modes, the note vault and the open position. The
              verdict sits inside it rather than in a panel of its own, because
              "allowed" and "place the order" are one thought. */}
          <Panel className="space-y-2">
            {decision === null ? null : decision.ok ? (
              <Pill color="#4ade80">{t.allowed}</Pill>
            ) : (
              <Note tone="stop">{refusalText(decision.reason, lang)}</Note>
            )}
            <Button
              onClick={() => void place()}
              disabled={
                realMoney !== "open" ||
                placePhase === "placing" ||
                decision === null ||
                !decision.ok ||
                !market
              }
            >
              {placePhase === "placing" ? t.placing : t.place}
            </Button>
            {placeMsg && (
              <p
                className={`text-center text-[12px] ${
                  placePhase === "done" ? "text-[#4ade80]" : "text-alert"
                }`}
              >
                {placeMsg}
              </p>
            )}
            <p className="text-ink-faint text-[11px]">{t.freshNote}</p>
          </Panel>

          <Panel className="space-y-2">
            <p className="text-ink-dim text-xs tracking-wide uppercase">
              {t.posTitle}
            </p>
            {position === null ? (
              <p className="text-ink-faint text-sm">{t.posNone}</p>
            ) : (
              <>
                <div className="text-ink flex items-baseline justify-between">
                  <span className="font-semibold">
                    {t.posSide[position.side]} {Math.abs(position.signedSize)}{" "}
                    {market}
                  </span>
                  <span className="font-mono text-sm">
                    {position.leverageX}x
                  </span>
                </div>
                <div className="text-ink-dim flex justify-between text-xs">
                  <span>{t.posEntry}</span>
                  <span className="font-mono">
                    {position.entryUsd?.toFixed(6) ?? "—"}
                  </span>
                </div>
                <div className="text-ink-dim flex justify-between text-xs">
                  <span>{t.posMark}</span>
                  <span className="font-mono">
                    {posMark?.toFixed(6) ?? "—"}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-ink-dim">{t.posPnl}</span>
                  <span
                    className={`font-mono ${
                      (position.unrealisedUsd ?? 0) < 0
                        ? "text-alert"
                        : "text-[#4ade80]"
                    }`}
                  >
                    {position.unrealisedUsd === null
                      ? "—"
                      : `${position.unrealisedUsd >= 0 ? "+" : ""}${position.unrealisedUsd.toFixed(4)}`}
                  </span>
                </div>
                {(position.unrealisedUsd ?? 0) < 0 && (
                  <Note tone="warn">{t.closeAtLoss}</Note>
                )}
                <div className="flex gap-2 pt-1">
                  <Button
                    onClick={() => void close(1)}
                    disabled={closeBusy}
                    className="flex-1"
                  >
                    {closeBusy ? t.closing : t.closeAll}
                  </Button>
                  <Button
                    onClick={() => void close(0.5)}
                    disabled={closeBusy}
                    className="flex-1"
                  >
                    {t.closeHalf}
                  </Button>
                </div>
                {closeMsg && (
                  <p className="text-ink-dim text-center text-[12px]">
                    {closeMsg}
                  </p>
                )}
              </>
            )}
          </Panel>

          {/* The agent, as one switch.
              The four modes still exist and are still reachable, in the
              disclosure below — but a permission does NOT get hidden behind a
              disclosure, so the sentence under the switch says in full what
              turning it on allows: close an open position, never open a new
              one. Someone who never opens the advanced section still knows
              exactly what they granted. */}
          <Panel className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-ink text-sm font-semibold">
                  {t.agentSimple}
                </p>
                <p className="text-ink-faint mt-0.5 text-xs">
                  {autonomy === "off"
                    ? t.agentSimpleOff
                    : `${t.agentSimpleOn} ${AUTONOMY_LABEL[autonomy](t)}`}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autonomy !== "off"}
                aria-label={t.agentSimple}
                disabled={
                  autoBusy || (autonomy === "off" && realMoney !== "open")
                }
                onClick={() =>
                  void setAutonomyMode(autonomy === "off" ? "exit_only" : "off")
                }
                className={`relative h-7 w-12 shrink-0 rounded-full border-2 transition-colors disabled:opacity-50 ${
                  autonomy === "off"
                    ? "border-hull-line bg-transparent"
                    : "border-phosphor bg-phosphor/20"
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${
                    autonomy === "off"
                      ? "bg-ink-faint left-0.5"
                      : "bg-phosphor left-[1.375rem]"
                  }`}
                />
              </button>
            </div>
            <p className="text-ink-faint text-[11px] leading-snug">
              {t.agentSimpleNote}
            </p>
            {autoMsg && (
              <p className="text-ink-dim text-center text-[12px]">{autoMsg}</p>
            )}
          </Panel>

          <Disclosure title={t.advanced} sub={t.advancedSub}>
            <Panel className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-ink-dim text-xs tracking-wide uppercase">
                  {t.leash}
                </p>
                {cota.anchorTxHash ? (
                  <a
                    href={`https://monadscan.com/tx/${cota.anchorTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-[#4ade80] underline"
                  >
                    {t.anchored} ✓
                  </a>
                ) : (
                  <Pill color="#a1a1aa">{t.notAnchored}</Pill>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1 text-sm">
                <span className="text-ink-dim">{t.market}</span>
                <span className="text-right font-mono">
                  {cota.markets.join(", ")}
                </span>
                <span className="text-ink-dim">{t.maxN}</span>
                <span className="text-right font-mono">
                  ${human(cota.maxNotionalUsdE6)}
                </span>
                <span className="text-ink-dim">{t.maxL}</span>
                <span className="text-right font-mono">
                  {Number(cota.maxLeverageX100) / 100}×
                </span>
                <span className="text-ink-dim">{t.dayLoss}</span>
                <span className="text-right font-mono">
                  ${human(cota.maxDailyLossUsdE6)}
                </span>
                <span className="text-ink-dim">{t.trades}</span>
                <span className="text-right font-mono">
                  {cota.maxTradesPerDay}
                </span>
              </div>
            </Panel>

            <label className="text-ink-dim block text-xs tracking-wide uppercase">
              {t.market}
            </label>
            <div className="flex flex-wrap gap-2">
              {cota.markets.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMarket(m)}
                  className="rounded-lg border px-3 py-1.5 text-sm font-semibold"
                  style={{
                    borderColor: market === m ? "#06b6d4" : "rgba(63,63,70,.4)",
                    color: market === m ? "#06b6d4" : "#a1a1aa",
                  }}
                >
                  {m}
                </button>
              ))}
            </div>

            {/* The price. Absent from this form until now, which meant sizing
                  a position in dollars with nothing on screen saying what the
                  thing cost or what spread the round trip would cross. */}
            <div className="border-hull-line bg-hull-2/40 rounded-xl border p-3">
              <div className="flex items-baseline justify-between">
                <span className="text-ink-dim font-mono text-[11px] tracking-[0.18em] uppercase">
                  {t.priceTitle}
                </span>
                {quote?.history?.changePct != null && (
                  <span
                    className={`font-mono text-xs ${
                      quote.history.changePct >= 0
                        ? "text-phosphor"
                        : "text-alert"
                    }`}
                  >
                    {quote.history.changePct >= 0 ? "+" : ""}
                    {quote.history.changePct.toFixed(2)}% {t.h24}
                  </span>
                )}
              </div>

              {quote === null ? (
                <p className="text-ink-faint mt-2 text-xs">
                  {quoteFailed ? t.priceUnknown : "…"}
                </p>
              ) : (
                <>
                  <Sparkline closes={quote.history?.closes ?? []} />
                  <dl className="text-ink-dim mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs">
                    <div className="flex justify-between">
                      <dt>{t.bid}</dt>
                      <dd className="text-ink">${quote.bidUsd.toFixed(6)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>{t.ask}</dt>
                      <dd className="text-ink">${quote.askUsd.toFixed(6)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>{t.mark}</dt>
                      <dd className="text-ink-faint">
                        ${quote.markUsd.toFixed(6)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>{t.spread}</dt>
                      <dd className="text-ink">
                        {quote.spreadBps === null
                          ? "—"
                          : `${quote.spreadBps.toFixed(1)} bps`}
                      </dd>
                    </div>
                  </dl>
                  <p className="text-ink-faint mt-2 text-[11px] leading-snug">
                    {t.markNote}
                  </p>
                </>
              )}
            </div>

            <div>
              <label className="text-ink-dim block text-xs tracking-wide uppercase">
                {t.leverage}
              </label>
              <input
                inputMode="decimal"
                value={lev}
                onChange={(e) => setLev(e.target.value.replace(/[^0-9.]/g, ""))}
                className="border-hull-line text-ink mt-1 w-full rounded-xl border-2 bg-transparent px-3 py-2 font-mono"
              />
            </div>

            <Button
              tone="ghost"
              onClick={() => void suggest()}
              disabled={kimiBusy || realMoney !== "open"}
            >
              {kimiBusy ? t.suggesting : `✨ ${t.suggest}`}
            </Button>
            {kimiNote && (
              <p className="text-ink-dim text-[12px] italic">“{kimiNote}”</p>
            )}

            <Panel className="space-y-3">
              <div>
                <p className="text-ink-dim text-xs tracking-wide uppercase">
                  {t.autoTitle}
                </p>
                <p className="text-ink-faint mt-1 text-xs">{t.autoLede}</p>
              </div>
              {/* Every option carries its own description, because the previous
                  version showed only the description of the mode you were
                  already on — so the only way to learn what "exit only" meant was
                  to SELECT it, and selecting it signs a permission grant.
                  Reading a menu must not change what your agent may do. */}
              <div className="flex flex-col gap-2">
                {(
                  [
                    ["off", t.autoOff, t.autoOffNote],
                    ["observe", t.autoObserve, t.autoObserveNote],
                    ["exit_only", t.autoExit, t.autoExitNote],
                    ["full", t.autoFull, t.autoFullNote],
                  ] as const
                ).map(([mode, label, note]) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={
                      autoBusy || (mode !== "off" && realMoney !== "open")
                    }
                    onClick={() => void setAutonomyMode(mode)}
                    className={`flex flex-col items-start gap-1 rounded-xl border-2 px-3 py-2 text-left ${
                      autonomy === mode ? "border-phosphor" : "border-hull-line"
                    } disabled:opacity-50`}
                  >
                    <span
                      className={`text-sm font-semibold ${
                        autonomy === mode ? "text-phosphor" : "text-ink-dim"
                      }`}
                    >
                      {label}
                      {autonomy === mode ? " ·\u00a0on" : ""}
                    </span>
                    <span className="text-ink-faint text-xs leading-snug">
                      {note}
                    </span>
                  </button>
                ))}
              </div>

              {autonomy !== "off" && autonomyUntil && (
                <p className="text-ink-faint text-xs">
                  {t.autoExpires}{" "}
                  {new Date(autonomyUntil).toLocaleDateString(
                    lang === "es" ? "es-MX" : "en-GB",
                  )}
                </p>
              )}
              {autoMsg && (
                <p className="text-ink-dim text-center text-[12px]">
                  {autoMsg}
                </p>
              )}

              <div className="border-hull-line space-y-1 border-t pt-3">
                <p className="text-ink-dim text-xs tracking-wide uppercase">
                  {t.histTitle}
                </p>
                {history.length === 0 ? (
                  <p className="text-ink-faint text-xs">{t.histNone}</p>
                ) : (
                  <ul className="space-y-1">
                    {history.map((h) => (
                      <li
                        key={h.id}
                        className="text-ink-dim flex items-baseline justify-between gap-2 font-mono text-[11px]"
                      >
                        <span className="text-ink-faint shrink-0">
                          {new Date(h.at).toLocaleTimeString(
                            lang === "es" ? "es-MX" : "en-GB",
                            { hour: "2-digit", minute: "2-digit" },
                          )}
                        </span>
                        <span
                          className={
                            h.act === "close"
                              ? "text-[#4ade80]"
                              : h.act === "open"
                                ? "text-phosphor"
                                : "text-ink-dim"
                          }
                        >
                          {h.act}
                        </span>
                        <span className="text-ink-faint grow truncate text-right">
                          {/* The amount first, because it is the thing worth
                              reading. A log of "close · take_profit" repeated
                              forty times is not evidence; a column of figures is
                              what a hunter can actually judge before deciding to
                              let the agent press the button. */}
                          {typeof h.detail?.netUsd === "number" && (
                            <span
                              className={
                                h.detail.netUsd >= 0
                                  ? "text-[#4ade80] mr-2"
                                  : "text-alert mr-2"
                              }
                            >
                              {h.detail.netUsd >= 0 ? "+" : ""}
                              {h.detail.netUsd.toFixed(4)}
                              {typeof h.detail.netBps === "number"
                                ? ` (${h.detail.netBps.toFixed(0)}bps)`
                                : ""}
                            </span>
                          )}
                          {h.why}
                          {h.detail?.observed
                            ? ` · ${t.histObserved}`
                            : h.dryRun
                              ? ` · ${t.histDry}`
                              : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {/* This list is DECISIONS. A decision that opened a position is
                    not a result, and reading one as the other is the confusion
                    that left a real closed trade invisible for two weeks. */}
                <a
                  href="/cota/history"
                  className="text-phosphor block pt-1 text-xs hover:underline"
                >
                  {t.histResults}
                </a>
              </div>
            </Panel>

            <Panel className="space-y-2">
              <p className="text-ink-dim text-xs tracking-wide uppercase">
                {t.noteTitle}
              </p>
              <p className="text-ink-faint text-xs">{t.noteLede}</p>
              {noteKey === null ? (
                <Button onClick={() => void unlockNotes()} disabled={noteBusy}>
                  {noteBusy ? t.noteUnlocking : t.noteUnlock}
                </Button>
              ) : (
                <>
                  <textarea
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder={t.notePlaceholder}
                    rows={4}
                    className="border-hull-line text-ink w-full rounded-xl border-2 bg-transparent px-3 py-2 text-sm outline-none"
                  />
                  <div className="flex gap-2">
                    <Button
                      onClick={() => void saveNote()}
                      disabled={noteBusy}
                      className="flex-1"
                    >
                      {noteBusy ? t.noteSaving : t.noteSave}
                    </Button>
                    <Button
                      onClick={() => {
                        setNoteText("");
                      }}
                      disabled={noteBusy}
                      className="flex-1"
                    >
                      {t.noteClear}
                    </Button>
                  </div>
                  <Note tone="warn">{t.noteNoRecovery}</Note>
                </>
              )}
              {noteMsg && (
                <p className="text-ink-dim text-center text-[12px]">
                  {noteMsg}
                </p>
              )}
            </Panel>

            {unreconciled && (
              <>
                <p className="text-ink-dim text-[12px]">{t.reconcileNote}</p>
                <Button onClick={() => void reconcile()} disabled={reconBusy}>
                  {reconBusy ? t.reconciling : t.reconcile}
                </Button>
              </>
            )}
            {forwardingOff && (
              <Button
                onClick={() => void enableForwarding()}
                disabled={fwdBusy || realMoney !== "open"}
              >
                {fwdBusy ? t.fwdFixing : t.fwdFix}
              </Button>
            )}
          </Disclosure>

          {/* Withdrawing the leash. Two taps, because it cannot be undone. */}
          {cota && (
            <div className="mt-6 border-t border-white/10 pt-4">
              {revokeArmed ? (
                <>
                  <p className="text-ink-dim mb-2 text-[12px]">
                    {t.revokeNote}
                  </p>
                  <div className="flex gap-2">
                    <Button onClick={() => void revoke()} disabled={revokeBusy}>
                      {revokeBusy ? t.revoking : t.revokeConfirm}
                    </Button>
                    <Button
                      onClick={() => setRevokeArmed(false)}
                      disabled={revokeBusy}
                    >
                      {t.revokeCancel}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-baseline gap-2">
                  <button
                    type="button"
                    onClick={() => setRevokeArmed(true)}
                    className="text-ink-dim text-[12px] underline underline-offset-2"
                  >
                    {t.revoke}
                  </button>
                  {/* An unlabelled destructive link makes people hesitate to
                      touch it at all, which is its own failure — it stays quiet
                      but says that reading it is safe. */}
                  <span className="text-ink-faint text-[11px]">
                    {t.revokeHint}
                  </span>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}

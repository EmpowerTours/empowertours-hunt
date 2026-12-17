"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addLoss6For,
  opensAgainst,
  type PositionView,
} from "@/lib/cota/venue/position-view";
import { Button, Disclosure, Note, Panel } from "@/components/ui/primitives";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { formatMon } from "@/components/hunt/format";
import { useAuthSlot } from "@/app/providers";
import { signInAccount } from "@/lib/auth/passkey";
import { publicClient } from "@/lib/cota/swap";
import {
  AUSD_ABI,
  AUSD_ADDRESS,
  MIN_DEPOSIT_6DP,
  explainDepositError,
} from "@/lib/cota/deposit";
import {
  ausdLabel,
  monLabel,
  type Balances,
  type OneClick,
  type Step,
} from "@/lib/cota/oneclick";
import {
  runPlan,
  strandedAfter,
  type RunResult,
} from "@/lib/cota/oneclick-run";
import { buildRunners, type Carry } from "@/lib/cota/oneclick-steps";
import { quoteExecutableRoutes } from "@/lib/cota/ausd-route";
import {
  SWAP_SIZING_BPS,
  planWithRouteQuote,
  type SwapQuote,
} from "@/lib/cota/route-plan";
import {
  MAX_SAVINGS_PCT,
  clampSavingsPct,
  planKeyFor,
  reviveSavingsPct,
  savingsBpsFromPct,
  savingsKey,
} from "@/lib/cota/savings";
import { usePersistentJson } from "@/components/hooks/usePersistentJson";
import { createLatest } from "@/lib/cota/latest";
import {
  clearPending,
  readPending,
  usablePending,
  type PendingDeposit,
} from "@/lib/cota/pending-deposit";
import { planDepositRecovery } from "@/lib/cota/recovery";
import { addNote, buildCards, type AddNote } from "@/lib/cota/position-card";
import {
  readChainPosition,
  type ChainPosition,
} from "@/lib/cota/venue/position-chain";
import { executableMarket } from "@/lib/cota/order";
import { savingsControlVisible } from "@/lib/cota/screen";

// ---------------------------------------------------------------------------
// The one control on the Cota hub.
//
// The hub had eleven buttons — swap, bridge, swap USDC, on-ramp, deposit,
// trade, risk, results, leaderboard, spot, enrol. Every one is a real step
// somebody has to take, in roughly that order, and together they ask a hunter
// who has just walked to a cache to work out which four apply to them. Eleven
// correct buttons are worse than one.
//
// WHAT IT MOSTLY DOES IS SAY NO, HONESTLY. Perpl will not accept a deposit
// under ten dollars — min_deposit_amount and min_account_open_amount are both
// 10000000 at six decimals in their own published context — and a spawn is one
// MON, about three and a half cents. So the usual answer is "you are 295 MON
// short", and the usual job of this panel is to say that with a number and a
// progress bar instead of offering a button that fails on tap.
//
// It never guesses a balance. Wallet MON and AUSD are read from the chain,
// collateral from Perpl, and the price from the live book. A panel that
// estimated any of them could tell a hunter they were ready when they were not,
// and they would find out by spending gas.
// ---------------------------------------------------------------------------

type Lang = "es" | "en";

const T = {
  es: {
    title: "Poner mi MON a trabajar",
    lede: "Un botón: cambia tu MON por AUSD (en Uniswap o en la caja de Cota, lo que pague más), lo deposita en Perpl y abre la operación bajo tu correa.",
    signIn: "Inicia sesión",
    checking: "Revisando tus saldos…",
    loadFailed: "No pudimos leer tus saldos",
    noPrice: "No se pudo leer el precio de MON ahora mismo.",
    noPosPrice:
      "No pudimos valorar tu posición abierta, así que no sabemos cuánto efectivo pide sumar a ella. Intenta de nuevo en un momento.",
    noRouteQuote:
      "No pudimos obtener un precio del cambio (Uniswap o la caja de Cota) ahora mismo. No cambiamos MON sin un precio real. Intenta de nuevo en un momento.",
    swapExpect: "Recibirás ≈ {expected} AUSD por {mon} MON en {route}.",
    swapMin:
      "Mínimo tras el 1% de deslizamiento: {min} AUSD. Si el precio baja de eso, el cambio no se hace.",
    routeV4: "Uniswap",
    routeDesk: "la caja de Cota",
    savingsTitle: "Ahorro",
    savingsHelp:
      "De cada cambio, {pct}% del AUSD se queda en tu cartera como ahorro. El resto va a Perpl. El AUSD que ya tienes nunca se toca.",
    savingsNone:
      "Sin ahorro: todo el AUSD del cambio va a Perpl. El AUSD que ya tienes nunca se toca.",
    savingsApplies: "El ahorro se aplica cuando esta pulsación cambia MON.",
    savingsShortHint:
      "Un ahorro menor baja el MON que necesitas. Muévelo para ver el nuevo número.",
    updating: "Actualizando el precio…",
    pendingTitle: "Falta terminar el depósito",
    pendingBody:
      "Tu último cambio sí se hizo, pero el depósito en Perpl no. Hay {perpl} AUSD de ese cambio esperando en tu cartera. Esto los deposita sin cambiar MON otra vez. Tu ahorro se queda en tu cartera.",
    pendingDo:
      "depositar en Perpl los {perpl} AUSD que esperan (sin cambiar MON)",
    pendingButton: "Terminar el depósito",
    pendingForget: "Olvidar esto (el AUSD se queda en mi cartera)",
    savingsSplit: "≈ {savings} AUSD al ahorro, ≈ {perpl} AUSD a Perpl.",
    savingsSplitMin: "Con el precio mínimo: al menos {perpl} AUSD a Perpl.",
    retry: "Reintentar",
    short: "Te falta para empezar",
    shortNote:
      "Perpl no acepta depósitos menores a 10 USD. No es nuestra regla, es la suya.",
    have: "Tienes",
    need: "Necesitas",
    keepHunting: "Seguir cazando MON →",
    ready: "Invertir",
    willDo: "Al presionar:",
    stepSwap:
      "cambiar MON por AUSD donde pague más (Uniswap o la caja de Cota)",
    stepDeposit:
      "depositar en Perpl el AUSD que no es ahorro (tu ahorro se queda en tu cartera)",
    stepLeash: "firmar tu correa (tú decides los límites)",
    stepTrade: "abrir la operación",
    working: "Trabajando…",
    notEnrolled: "Primero necesitas una llave de operación.",
    enrol: "Crear mi llave →",
    failed: "No se pudo completar",
    advanced: "Ajustes avanzados",
    howMuch: "¿Cuánto de tu MON?",
    whichWay: "¿Hacia dónde?",
    all: "Todo",
    pctNone: "Solo lo mínimo que exige Perpl. Tu MON se queda donde está.",
    pctOf: "≈ {mon} MON de tu cartera.",
    dirUp: "Largo",
    dirDown: "Corto",
    dirUpSub: "ganas si MON sube",
    dirDownSub: "ganas si MON baja",
    reqTitle: "Lo que necesitas para empezar",
    reqNote:
      "Perpl no acepta depósitos menores a 10 USD. Hoy eso son unos {mon} MON en tu cartera. No es nuestra regla, es la suya — y es lo mismo para cualquier cazador nuevo.",
    riskShort:
      "Dinero real, con apalancamiento. Puedes perder lo que depositas.",
    monIdle:
      "Tu MON se queda en tu cartera: Perpl no acepta depósitos menores a 10 USD y lo tuyo vale menos que eso.",
    monUnchosen:
      "Tu MON se queda en tu cartera. Elige un porcentaje arriba para ponerlo a trabajar.",
    tooSmallToDeposit:
      "Ese porcentaje no alcanza el mínimo de depósito de Perpl (10 USD), así que tu MON se queda donde está y la operación usa el colateral que ya tienes. Elige un porcentaje mayor para agregar más.",
    riskTitle: "Esto es dinero real y puedes perderlo",
    riskBody:
      "Operas con apalancamiento en Perpl. Si el precio se mueve fuerte en tu contra, Perpl liquida la posición y pierdes el colateral que depositaste.",
    riskLeash:
      "Tu correa limita lo que el agente puede ABRIR — apalancamiento, tamaño, pérdida diaria. No cierra una posición por ti y no detiene al mercado.",
    riskNoLiq:
      "No te mostramos un precio de liquidación a propósito: Perpl documenta sus márgenes en unidades que se contradicen, y un número sacado de la unidad equivocada te diría que estás más seguro de lo que estás.",
    doneTitle: "Listo",
    doneBody:
      "Tu operación está abierta bajo tu correa. Puedes verla y cerrarla cuando quieras en Resultados.",
    tooSmallTitle: "Tu correa permite menos de lo mínimo",
    tooSmallBody:
      "El mercado no llena órdenes menores a 3 USD. Sube el tope de tamaño de tu correa en los ajustes avanzados y vuelve aquí.",
    posTitle: "Ya tienes una posición abierta en Perpl",
    posLong: "Largo",
    posShort: "Corto",
    posEntryNow: "Entrada {entry} · ahora {now}",
    posPnl: "Ganancia/pérdida",
    posMoney: "Colateral {c} · valor neto {e}",
    posNoLiq:
      "Precio de liquidación: ninguno. Tu valor neto es mayor que todo lo que vale la posición, así que ni un precio de $0 la liquidaría.",
    posLiqUnknown:
      "Precio de liquidación: no se muestra. Las reglas de margen de Perpl no son lo bastante claras para estimarlo aquí.",
    posFree: "Libre en Perpl: {free}",
    posManage: "Administrar esta posición en Operar →",
    posRaw: "{market} {side} {size} (los detalles están en Operar)",
    sideLong: "posición larga",
    sideShort: "posición corta",
    wordLong: "largo",
    wordShort: "corto",
    noteAdds:
      "Una nueva operación en {market} de este lado se suma a esta posición.",
    noteUp:
      "Tu {side} va ganando {gain}. Una operación nueva en {market} se suma a ella.",
    noteRoom:
      "Tu {side} va perdiendo {loss}. Perpl obliga a cubrir eso primero con cualquier operación nueva en {market}, así que esta pulsación puede sumar unos {add}.",
    noteBlocked:
      "Tu {side} va perdiendo {loss}. Perpl obliga a cubrir eso primero con cualquier operación nueva en {market}, así que una operación nueva no cabe hasta que agregues unos {need} más o cierres o reduzcas esta posición.",
    noteOpposite:
      "Elegiste {chosen}, lo contrario de tu {held}. En Perpl eso la reduce o la cierra (una orden mayor la voltea); no abre una operación nueva. Esta app no la envía desde aquí: cierra o reduce la {held} en Operar primero.",
    addLossTitle: "Sumar a esta posición necesita más efectivo primero",
    addLossBody:
      "Tienes {free} USD libres, así que caben {room} USD, y Perpl no llena menos de 3 USD.",
    addLossOptions: "Lo que puedes hacer:",
    addLossMore:
      "Poner más MON: elige un porcentaje mayor arriba. Te faltan unos {more} USD en Perpl, y Perpl solo acepta depósitos de 10 USD o más.",
    addLossClose:
      "Cerrar o reducir la posición en Operar: eso libera el efectivo.",
    addLossSmaller:
      "Una cantidad menor no ayuda: el problema es el espacio libre, no el tamaño que pides.",
    addLossNothing: "No se cambió ni se envió nada.",
  },
  en: {
    title: "Put my MON to work",
    lede: "One button: swaps your MON for AUSD (on Uniswap or Cota's desk, whichever pays more), deposits it at Perpl, and opens the trade under your leash.",
    signIn: "Sign in",
    checking: "Checking your balances…",
    loadFailed: "We could not read your balances",
    noPrice: "Could not read the MON price just now.",
    noPosPrice:
      "Could not price your open position, so we do not know how much cash adding to it needs. Try again in a moment.",
    noRouteQuote:
      "Could not get a swap price (Uniswap or Cota's desk) just now. We will not swap MON without a real price. Try again in a moment.",
    swapExpect: "You will get ≈ {expected} AUSD for {mon} MON on {route}.",
    swapMin:
      "Minimum after 1% slippage: {min} AUSD. If the price falls below that, the swap does not run.",
    routeV4: "Uniswap",
    routeDesk: "Cota's desk",
    savingsTitle: "Savings",
    savingsHelp:
      "From each swap, {pct}% of the AUSD stays in your wallet as savings. The rest goes to Perpl. AUSD you already hold is never touched.",
    savingsNone:
      "No savings: all the AUSD from the swap goes to Perpl. AUSD you already hold is never touched.",
    savingsApplies: "Savings apply when this press swaps MON.",
    savingsShortHint:
      "A smaller savings share lowers the MON you need. Move it to see the new number.",
    updating: "Updating the quote…",
    pendingTitle: "A deposit is waiting to finish",
    pendingBody:
      "Your last swap went through, but the deposit to Perpl did not. {perpl} AUSD from that swap is waiting in your wallet. This deposits it without swapping MON again. Your savings stay in your wallet.",
    pendingDo: "deposit the waiting {perpl} AUSD at Perpl (no new swap)",
    pendingButton: "Finish the deposit",
    pendingForget: "Forget this (the AUSD stays in my wallet)",
    savingsSplit: "≈ {savings} AUSD to savings, ≈ {perpl} AUSD to Perpl.",
    savingsSplitMin: "At the minimum price: at least {perpl} AUSD to Perpl.",
    retry: "Try again",
    short: "Not enough yet",
    shortNote:
      "Perpl refuses deposits under $10. That is their rule, not ours.",
    have: "You have",
    need: "You need",
    keepHunting: "Go hunt more MON →",
    ready: "Invest",
    willDo: "One press will:",
    stepSwap: "swap MON for AUSD wherever pays more (Uniswap or Cota's desk)",
    stepDeposit:
      "deposit the AUSD that is not savings at Perpl (your savings stay in your wallet)",
    stepLeash: "sign your leash (you set the limits)",
    stepTrade: "open the trade",
    working: "Working…",
    notEnrolled: "You need a trading key first.",
    enrol: "Create my key →",
    failed: "Could not finish",
    advanced: "Advanced settings",
    howMuch: "How much of your MON?",
    whichWay: "Which way?",
    all: "All",
    pctNone: "Only the minimum Perpl requires. Your MON stays where it is.",
    pctOf: "≈ {mon} MON from your wallet.",
    dirUp: "Long",
    dirDown: "Short",
    dirUpSub: "you gain if MON rises",
    dirDownSub: "you gain if MON falls",
    reqTitle: "What you need to start",
    reqNote:
      "Perpl refuses deposits under $10. Today that is about {mon} MON in your wallet. That is their rule, not ours — and it is the same for every new hunter.",
    riskShort: "Real money, with leverage. You can lose what you deposit.",
    monIdle:
      "Your MON stays in your wallet: Perpl refuses deposits under $10 and yours is worth less than that.",
    monUnchosen:
      "Your MON stays in your wallet. Pick a percentage above to put it to work.",
    tooSmallToDeposit:
      "That share is under Perpl's $10 deposit minimum, so your MON stays where it is and the trade uses the collateral you already have. Pick a bigger share to add more.",
    riskTitle: "This is real money and you can lose it",
    riskBody:
      "You are trading with leverage on Perpl. If the price moves hard against you, Perpl liquidates the position and the collateral you deposited is gone.",
    riskLeash:
      "Your leash limits what the agent may OPEN — leverage, size, daily loss. It does not close a position for you and it cannot stop the market.",
    riskNoLiq:
      "We deliberately do not show you a liquidation price: Perpl documents its margin figures in contradictory units, and a number taken from the wrong one would tell you that you are safer than you are.",
    doneTitle: "Done",
    doneBody:
      "Your trade is open under your leash. You can watch it and close it any time from Results.",
    tooSmallTitle: "Your leash allows less than the minimum",
    tooSmallBody:
      "The market will not fill an order under $3. Raise your leash's size ceiling in advanced settings and come back.",
    posTitle: "You already have a position open at Perpl",
    posLong: "Long",
    posShort: "Short",
    posEntryNow: "Entry {entry} · now {now}",
    posPnl: "Profit/loss",
    posMoney: "Collateral {c} · equity {e}",
    posNoLiq:
      "Liquidation price: none. Your equity is more than the whole position is worth, so even a price of $0 would not liquidate it.",
    posLiqUnknown:
      "Liquidation price: not shown. Perpl's margin rules are not clear enough to estimate one here.",
    posFree: "Free at Perpl: {free}",
    posManage: "Manage this position in Trade →",
    posRaw: "{market} {side} {size} (details are in Trade)",
    sideLong: "long",
    sideShort: "short",
    wordLong: "long",
    wordShort: "short",
    noteAdds: "A new {market} trade on this side adds to this position.",
    noteUp: "Your {side} is up {gain}. A new {market} trade adds to it.",
    noteRoom:
      "Your {side} is down {loss}. Perpl makes a new {market} trade cover that first, so this press can add about {add}.",
    noteBlocked:
      "Your {side} is down {loss}. Perpl makes a new {market} trade cover that first, so a new {market} trade can't fit until you add about {need} more or close or shrink this position.",
    noteOpposite:
      "You picked {chosen}, the opposite of your {held}. On Perpl that reduces or closes it (a bigger order flips it); it does not open a new trade. This app does not send that from here: close or shrink the {held} in Trade first.",
    addLossTitle: "Adding to this position needs more cash first",
    addLossBody:
      "You have ${free} free, so there is room for ${room}, and Perpl will not fill less than $3.",
    addLossOptions: "What you can do:",
    addLossMore:
      "Put in more MON: pick a bigger share above. You are about ${more} short at Perpl, and Perpl only takes deposits of $10 or more.",
    addLossClose:
      "Close or shrink the position in Trade, which frees the cash.",
    addLossSmaller:
      "A smaller amount does not help: the problem is the free room, not the size you ask for.",
    addLossNothing: "Nothing was swapped or sent.",
  },
} as const;

/**
 * MON held back for gas, derived from the live base fee rather than guessed.
 *
 * A flat reserve is the same mistake as a flat gas limit: wrong the moment the
 * route or the base fee moves, and on Monad the whole limit is charged whether
 * it is used or not, so being wrong is paid for in full. Four transactions at a
 * generous limit, priced at the fee the chain is quoting right now.
 */
const GAS_UNITS_WHOLE_FLOW = 1_600_000n;

/**
 * The smallest order Perpl will actually fill, 6dp.
 *
 * Chain-verified on MON: a $1 market order filled 0 and came back
 * TakerOrderSettlementFailed; a $3 one filled fully. Below this an order does
 * not trade small, it fails — and the worst moment to discover that is after
 * three irreversible steps have already moved the money.
 */
const MIN_FILLABLE_6DP = 3_000_000n;

/**
 * The leash a one-click press signs, and the order it then places.
 *
 * ONE TIMES LEVERAGE, deliberately, and not the 2x the leash permits. The
 * ceiling is what the hunter authorises; the order is what this button actually
 * sends, and they do not have to be the same number. At 1x a liquidation needs
 * the price to go to roughly nothing, which turns the risk disclosed above from
 * a live hazard into a remote one for the person who pressed a button they did
 * not fully understand. Advanced settings are where someone who does understand
 * raises it.
 */
const ONE_CLICK = {
  venue: "perpl" as const,
  markets: ["MON"] as const,
  maxNotionalUsdE6: 50_000_000n,
  maxLeverageX100: 200n,
  maxDailyLossUsdE6: 10_000_000n,
  maxTradesPerDay: 5,
  durationSeconds: 30n * 24n * 60n * 60n,
  market: "MON",
  side: "long" as const,
  leverageX: 1,
};

export function OneClickPanel({ lang }: { lang: Lang }) {
  const t = T[lang];
  const auth = useAuthSlot();

  const [plan, setPlan] = useState<OneClick | null>(null);
  const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  // What is already open at Perpl, read through the hunter's own key — so
  // nobody has to go to app.perpl.xyz to find out what is holding margin.
  const [positions, setPositions] = useState<PositionView[]>([]);
  // What the exchange says about the position this panel would add to, the
  // live MON mark, and the free collateral — refreshed with every load, so the
  // position card moves with the quote.
  const [chainPos, setChainPos] = useState<ChainPosition | null>(null);
  const [quoteMark, setQuoteMark] = useState<number | null>(null);
  const [freeUsd, setFreeUsd] = useState<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<Step | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  /** The digest of an already-live leash, when there is one to trade under. */
  const [liveDigest, setLiveDigest] = useState<string | null>(null);
  /** Share of wallet MON to deploy. null = only what the venue's floor needs. */
  const [pct, setPct] = useState<number | null>(null);
  const [side, setSide] = useState<"long" | "short">("long");
  // Share of each swap's AUSD kept in the wallet as savings. Stored per wallet
  // in this browser; 10% until the hunter changes it. A slider drag only
  // changes the draft, and the setting is committed on release, so one drag is
  // one re-quote and not one per pixel.
  const savingsAddress =
    auth.status === "signed-in" ? (auth.walletAddress ?? null) : null;
  const [savedPct, setSavedPct] = usePersistentJson(
    savingsKey(savingsAddress),
    reviveSavingsPct,
  );
  const [draftPct, setDraftPct] = useState<number | null>(null);
  const savingsPct = savedPct;
  // What the plan on screen was built for, and the guard that drops a slower,
  // older load. A press only runs a plan made for the CURRENT settings.
  const [planFor, setPlanFor] = useState<string | null>(null);
  const latest = useRef(createLatest());
  // A swap that landed whose deposit did not. See pending-deposit.ts.
  const [pending, setPending] = useState<PendingDeposit | null>(null);
  const settingsKey = planKeyFor(pct, savingsPct, side);
  // Also stale while the slider is mid-drag: its number is not the plan's yet.
  const stale =
    planFor !== settingsKey || (draftPct !== null && draftPct !== savingsPct);

  const load = useCallback(async () => {
    if (auth.status !== "signed-in") return;
    const address = auth.walletAddress as `0x${string}` | null;
    if (!address) return;
    // The newest load wins. A slower one still in flight when the settings
    // change must not land afterwards and put an old plan back.
    const token = latest.current.next();
    const forKey = planKeyFor(pct, savingsPct, side);
    try {
      const pub = publicClient();
      // READ-ONLY, so no passkey ceremony. The address is already in the
      // session; signInAccount() derives the signing KEY, which reading two
      // balances does not need. Calling it here put a WebAuthn ceremony in
      // front of every page load — the "it takes a while" — and, worse, any
      // failure in it left the panel on "checking your balances" with no error
      // and no retry, because the loading branch returns before the failure
      // notice can render. The key is fetched when the button is pressed,
      // which is the moment a signature is actually needed.

      const [monWei, ausd6, accountRes, quoteRes, cotaRes, fee] =
        await Promise.all([
          pub.getBalance({ address }),
          pub.readContract({
            address: AUSD_ADDRESS,
            abi: AUSD_ABI,
            functionName: "balanceOf",
            args: [address],
          }) as Promise<bigint>,
          fetch("/api/cota/account", { cache: "no-store" }).then((r) =>
            r.ok ? r.json() : null,
          ),
          fetch("/api/cota/quote?market=MON", { cache: "no-store" }).then(
            (r) => (r.ok ? r.json() : null),
          ),
          fetch("/api/cota", { cache: "no-store" }).then((r) =>
            r.ok ? r.json() : null,
          ),
          pub.getGasPrice(),
        ]);

      // A missing price is not a reason to guess one. Without it there is no
      // honest way to say how much MON a ten dollar deposit costs, so the panel
      // stays in its loading state rather than inventing a number.
      const monUsd = quoteRes?.askUsd ?? quoteRes?.markUsd ?? null;
      if (typeof monUsd !== "number" || !(monUsd > 0)) {
        // No price, no honest answer about how much MON a $10 deposit costs.
        // Said out loud rather than returned silently: a bare `return` here
        // left the panel on "checking your balances" for as long as the page
        // stayed open, which is indistinguishable from the app being broken.
        if (latest.current.isCurrent(token)) setFailed(t.noPrice);
        return;
      }

      // What an add to the open position must collateralize. Without it the
      // order was sized from free balance alone and a long $19.24 down was
      // offered "Invest $19.72" against $20.23 free, which the trade route then
      // refused after the leash was signed. null = cannot be priced; the route
      // refuses that too, so the panel says so rather than offer a button.
      const openPositions: PositionView[] =
        accountRes?.account?.positions ?? [];
      const addLoss6 = addLoss6For(openPositions, ONE_CLICK.market, side, {
        markUsd:
          typeof quoteRes?.markUsd === "number" ? quoteRes.markUsd : null,
        askUsd: monUsd,
      });
      if (addLoss6 === null) {
        if (latest.current.isCurrent(token)) {
          // Drop the old plan too: a same-settings reload would otherwise leave
          // it pressable, running its swap and deposit before the route refuses.
          setPlan(null);
          setPlanFor(null);
          setPositions([]);
          setFailed(t.noPosPrice);
        }
        return;
      }

      // The exchange's own figures for the open MON position, when there is one:
      // collateral, funding, its mark. A failed read is just no figures.
      const tradedMarket = executableMarket(ONE_CLICK.market);
      const accountId = accountRes?.account?.accountId;
      const chain =
        tradedMarket &&
        typeof accountId === "number" &&
        openPositions.some((p) => p.market === ONE_CLICK.market)
          ? await readChainPosition(
              pub,
              tradedMarket.id,
              accountId,
              tradedMarket.priceDecimals,
            )
          : null;

      const now = Date.now();
      // IT MUST NAME THE MARKET WE INTEND TO TRADE. Taking the newest live
      // leash of any market is wrong and was only working by luck: this wallet
      // holds 17 live leashes, most of them BTC and PUMP, and whichever was
      // signed last would have been handed to a MON order. enforce.ts would
      // then refuse it for naming a market the Cota does not cover — the
      // correct refusal, arriving after the money had already moved.
      const live = (cotaRes?.cotas ?? []).find(
        (c: {
          revokedAt: string | null;
          notAfter: string;
          markets: string[];
        }) =>
          c.revokedAt === null &&
          new Date(c.notAfter).getTime() > now &&
          (c.markets ?? []).includes(ONE_CLICK.market),
      ) as { digest: string; maxNotionalUsdE6: string } | undefined;
      const hasLeash = Boolean(live);

      const b: Balances = {
        walletMonWei: monWei,
        walletAusd6: ausd6,
        // AVAILABLE, not balance: margin already locked by an open position
        // or order cannot back a new one, and sizing from the balance would
        // count it twice. An open position's own collateral is held apart from
        // this already (`c` on the position frame).
        perplAusd6: BigInt(
          Math.round(
            (accountRes?.account?.availableUsd ??
              accountRes?.account?.balanceUsd ??
              0) * 1e6,
          ),
        ),
      };
      // A swap that landed whose deposit did not: finish THAT, never swap again.
      // The record only counts while the wallet still holds that much AUSD; if
      // it holds less the AUSD went elsewhere and what is left may be savings.
      const rec = readPending(address);
      const usable = usablePending(rec, ausd6);
      if (rec && !usable) clearPending(address);

      const conditions = {
        enrolled: Boolean(accountRes?.enrolled),
        hasLeash,
        monUsd,
        minDeposit6: MIN_DEPOSIT_6DP,
        // NOT the deposit floor. Perpl publishes min_deposit_amount and
        // min_account_open_amount, both $10 — those govern getting AUSD IN.
        // Neither is a minimum balance required to trade, and nothing in
        // their context publishes one. Using $10 here meant a hunter holding
        // $5 of collateral was told to deposit another $10 before they could
        // trade at all, when the only floor their order actually faces is the
        // venue's fill minimum.
        minTrade6: MIN_FILLABLE_6DP,
        // The order has to fit under whichever leash governs it — the live
        // one, or the one this press would sign.
        leashMaxNotional6: live ? BigInt(live.maxNotionalUsdE6) : null,
        oneClickNotional6: ONE_CLICK.maxNotionalUsdE6,
        minFillable6: MIN_FILLABLE_6DP,
        targetMonWei: pct === null ? null : (monWei * BigInt(pct)) / 100n,
        gasReserveWei: GAS_UNITS_WHOLE_FLOW * fee,
        // Overridden by planWithRouteQuote, which sizes the swap from the
        // route's own quote; the perp price above only seeds it.
        slippageBps: SWAP_SIZING_BPS,
        savingsBps: savingsBpsFromPct(savingsPct),
        addLoss6,
      };
      const routed = usable
        ? {
            plan: planDepositRecovery(b, conditions, BigInt(usable.perplAusd6)),
            swap: null,
          }
        : await planWithRouteQuote(b, conditions, (m) =>
            quoteExecutableRoutes(address, m),
          );
      // Everything the screen shows is applied together, and only if no newer
      // load has started since this one did.
      if (!latest.current.isCurrent(token)) return;
      setFailed(null);
      setLiveDigest(live?.digest ?? null);
      setBalances(b);
      setPositions(accountRes?.account?.positions ?? []);
      setChainPos(chain);
      setQuoteMark(
        typeof quoteRes?.markUsd === "number" ? quoteRes.markUsd : null,
      );
      setFreeUsd(
        typeof accountRes?.account?.availableUsd === "number"
          ? accountRes.account.availableUsd
          : null,
      );
      setPending(usable);
      setPlanFor(forKey);
      setPlan(routed.plan);
      setSwapQuote(routed.swap);
    } catch (err) {
      if (latest.current.isCurrent(token))
        setFailed(String((err as { message?: string })?.message ?? err));
    }
  }, [auth.status, auth.walletAddress, pct, savingsPct, side, t.noPosPrice]);

  useEffect(() => {
    // Deferred a tick so load()'s setState calls run outside the effect body
    // (react-hooks/set-state-in-effect). Same single load per change.
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  // Keep the quote, the position card and the plan current while the screen is
  // open. Never while a press is running: that one runs the plan it started with.
  useEffect(() => {
    if (busy) return;
    const id = setInterval(() => void load(), 30_000);
    return () => clearInterval(id);
  }, [load, busy]);

  // The Savings slider. Used on the main screen AND on the "not enough yet"
  // screen: a wallet that is short at the saved share has to be able to lower it
  // from there, or the only way out would be a setting it can no longer reach.
  const savingsControl = (showApplies: boolean) => (
    <>
      {/* SAVINGS. A share of the AUSD each swap delivers stays in the wallet.
          The AUSD already there is never deposited, so this only ever grows. */}
      <div>
        <div className="flex items-baseline justify-between">
          <p className="text-ink-dim text-xs tracking-wide uppercase">
            {t.savingsTitle}
          </p>
          <span className="text-ink font-mono text-sm" translate="no">
            {draftPct ?? savingsPct}%
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={MAX_SAVINGS_PCT}
          step={1}
          value={draftPct ?? savingsPct}
          aria-label={t.savingsTitle}
          disabled={busy}
          onChange={(e) => setDraftPct(clampSavingsPct(Number(e.target.value)))}
          onPointerUp={(e) => {
            setSavedPct(clampSavingsPct(Number(e.currentTarget.value)));
            setDraftPct(null);
          }}
          onKeyUp={(e) => {
            setSavedPct(clampSavingsPct(Number(e.currentTarget.value)));
            setDraftPct(null);
          }}
          onBlur={(e) => {
            setSavedPct(clampSavingsPct(Number(e.currentTarget.value)));
            setDraftPct(null);
          }}
          className="accent-phosphor mt-1.5 w-full"
        />
        <p className="text-ink-faint mt-1 text-[11px]">
          {savingsPct === 0
            ? t.savingsNone
            : t.savingsHelp.replace("{pct}", String(savingsPct))}
        </p>
        {showApplies && (
          <p className="text-ink-faint text-[11px]">{t.savingsApplies}</p>
        )}
      </div>
    </>
  );

  if (auth.status !== "signed-in") {
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        <p className="text-ink-dim text-sm">{t.lede}</p>
        <SignInPrompt label={t.signIn} />
      </Panel>
    );
  }

  if (plan === null || balances === null) {
    return (
      <Panel className="space-y-3" noTranslate>
        <p className="text-ink-dim text-sm">
          {failed ? t.loadFailed : t.checking}
        </p>
        {failed && (
          <>
            <p className="text-ink-faint text-[11px] break-words">{failed}</p>
            <Button
              onClick={() => {
                setFailed(null);
                void load();
              }}
            >
              {t.retry}
            </Button>
          </>
        )}
      </Panel>
    );
  }

  const pctControl = (
    <div>
      <p className="text-ink-dim text-xs tracking-wide uppercase">
        {t.howMuch}
      </p>
      <div className="mt-1.5 grid grid-cols-4 gap-2">
        {([5, 30, 80, 100] as const).map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setPct(pct === n ? null : n)}
            className={`min-h-11 rounded-xl border-2 font-mono text-sm ${
              pct === n
                ? "border-phosphor text-phosphor"
                : "border-hull-line text-ink-dim"
            }`}
          >
            {n === 100 ? t.all : `${n}%`}
          </button>
        ))}
      </div>
      <p className="text-ink-faint mt-1 text-[11px]">
        {pct === null
          ? t.pctNone
          : t.pctOf.replace(
              "{mon}",
              monLabel((balances.walletMonWei * BigInt(pct)) / 100n),
            )}
      </p>
    </div>
  );

  const sideControl = (
    <div>
      <p className="text-ink-dim text-xs tracking-wide uppercase">
        {t.whichWay}
      </p>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        {(["long", "short"] as const).map((sd) => (
          <button
            key={sd}
            type="button"
            onClick={() => setSide(sd)}
            className={`min-h-12 rounded-xl border-2 px-2 text-sm font-semibold ${
              side === sd
                ? "border-phosphor text-phosphor"
                : "border-hull-line text-ink-dim"
            }`}
          >
            {sd === "long" ? t.dirUp : t.dirDown}
            <span className="mt-0.5 block text-[11px] font-normal opacity-70">
              {sd === "long" ? t.dirUpSub : t.dirDownSub}
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  const pendingNote = pending && (
    <Note tone="warn" title={t.pendingTitle}>
      <span className="block">
        {t.pendingBody.replace(
          "{perpl}",
          ausdLabel(BigInt(pending.perplAusd6)),
        )}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (savingsAddress) clearPending(savingsAddress);
          void load();
        }}
        className="text-ink-faint mt-2 text-[11px] underline"
      >
        {t.pendingForget}
      </button>
    </Note>
  );

  // What the hunter already holds, and what it means for THIS press. Shown
  // before any press and on every screen that can end in "blocked", because the
  // 2026-12-08 failure was a losing position nobody had been told about.
  const money = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
  const price = (n: number) => `$${n.toFixed(6)}`;
  const cards = buildCards(positions, ONE_CLICK.market, quoteMark, chainPos);
  const note: AddNote = addNote({
    cards,
    market: ONE_CLICK.market,
    side,
    plan,
  });
  const sideWord = (sd: "long" | "short") =>
    sd === "long" ? t.sideLong : t.sideShort;
  const noteText = (() => {
    const m = ONE_CLICK.market;
    switch (note.kind) {
      case "none":
        return null;
      case "adds":
        return note.gainUsd > 0
          ? t.noteUp
              .replace("{side}", sideWord(note.side))
              .replace("{gain}", money(note.gainUsd))
              .replace("{market}", m)
          : t.noteAdds.replace("{market}", m);
      case "room":
        return t.noteRoom
          .replace("{side}", sideWord(note.side))
          .replace("{loss}", money(note.lossUsd))
          .replace("{market}", m)
          .replace("{add}", money(note.addUsd));
      case "blocked":
        return t.noteBlocked
          .replace("{side}", sideWord(note.side))
          .replace("{loss}", money(note.lossUsd))
          .replaceAll("{market}", m)
          .replace("{need}", money(note.needUsd));
      case "opposite":
        return t.noteOpposite
          .replace(
            "{chosen}",
            note.chosen === "long" ? t.wordLong : t.wordShort,
          )
          .replaceAll("{held}", sideWord(note.held));
    }
  })();
  const positionsCard = cards.length > 0 && (
    <Note tone="warn" title={t.posTitle}>
      {cards.map((c, i) =>
        c.raw ? (
          <span key={i} className="block font-mono text-xs">
            {t.posRaw
              .replace("{market}", c.market)
              .replace("{side}", c.side)
              .replace("{size}", String(c.size))}
          </span>
        ) : (
          <span key={i} className="mb-2 block text-xs">
            <span className="block font-mono font-semibold">
              {c.side === "short" ? t.posShort : t.posLong} {c.market} ·{" "}
              {c.size.toLocaleString("en-US")} · {c.leverageX}x
            </span>
            {c.entryUsd !== null && (
              <span className="block font-mono">
                {t.posEntryNow
                  .replace("{entry}", price(c.entryUsd))
                  .replace(
                    "{now}",
                    c.markUsd !== null ? price(c.markUsd) : "?",
                  )}
              </span>
            )}
            {c.pnlUsd !== null && (
              <span className="block font-mono">
                {t.posPnl}{" "}
                <span
                  className={c.pnlUsd < 0 ? "text-alert" : "text-phosphor"}
                  translate="no"
                >
                  {c.pnlUsd < 0 ? "" : "+"}
                  {money(c.pnlUsd)}
                  {c.pnlPct !== null
                    ? ` (${c.pnlPct < 0 ? "" : "+"}${c.pnlPct.toFixed(1)}%)`
                    : ""}
                </span>
              </span>
            )}
            {c.collateralUsd !== null && c.equityUsd !== null && (
              <span className="block font-mono">
                {t.posMoney
                  .replace("{c}", money(c.collateralUsd))
                  .replace("{e}", money(c.equityUsd))}
              </span>
            )}
            {c.collateralUsd !== null && (
              <span className="text-ink-dim mt-0.5 block">
                {c.noLiquidation ? t.posNoLiq : t.posLiqUnknown}
              </span>
            )}
          </span>
        ),
      )}
      {freeUsd !== null && (
        <span className="block font-mono text-xs">
          {t.posFree.replace("{free}", money(freeUsd))}
        </span>
      )}
      {noteText && (
        <span className="mt-2 block text-xs font-semibold">{noteText}</span>
      )}
      <a href="/cota/trade" className="mt-2 block font-semibold underline">
        {t.posManage}
      </a>
    </Note>
  );

  if (!plan.ok && plan.reason === "not_enrolled") {
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        <p className="text-ink-dim text-sm">{t.notEnrolled}</p>
        <a
          href="/cota/enroll"
          className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
        >
          {t.enrol}
        </a>
      </Panel>
    );
  }

  // No real swap price, no plan. Said out loud, with a retry: the panel never
  // falls back to the perp price, which is what over-promised on 2026-12-07.
  if (!plan.ok && plan.reason === "no_route_quote") {
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        <p className="text-ink-dim text-sm">{t.noRouteQuote}</p>
        <Button
          onClick={() => {
            setFailed(null);
            void load();
          }}
        >
          {t.retry}
        </Button>
      </Panel>
    );
  }

  // The open position is down and the free cash does not cover it plus the
  // smallest order Perpl fills. Said BEFORE any step, with the controls that can
  // change it, instead of a button that fails after the leash is signed.
  if (!plan.ok && plan.reason === "add_loss" && plan.addLoss) {
    const a = plan.addLoss;
    const more = a.needFree6 > a.free6 ? a.needFree6 - a.free6 : 0n;
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        {positionsCard}
        {pendingNote}
        {!pending && pctControl}
        {sideControl}
        <Note tone="warn" title={t.addLossTitle}>
          <span className="block">
            {t.addLossBody
              .replace("{free}", ausdLabel(a.free6))
              .replace("{room}", ausdLabel(a.maxAdd6))}
          </span>
          <span className="mt-2 block font-semibold">{t.addLossOptions}</span>
          <span className="block">
            - {t.addLossMore.replace("{more}", ausdLabel(more))}
          </span>
          <span className="block">- {t.addLossClose}</span>
          <span className="block">- {t.addLossSmaller}</span>
          <span className="mt-1 block">{t.addLossNothing}</span>
        </Note>
        <a href="/cota/trade" className="block font-semibold underline">
          {lang === "es" ? "Ir a operar →" : "Go to trade →"}
        </a>
      </Panel>
    );
  }

  if (!plan.ok && plan.reason === "below_min_order") {
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        {positionsCard}
        <Note tone="warn" title={t.tooSmallTitle}>
          {t.tooSmallBody}
        </Note>
      </Panel>
    );
  }

  const showSavings = savingsControlVisible(plan, pending !== null);

  if (!plan.ok) {
    const pct =
      plan.needMonWei > 0n
        ? Number((plan.haveMonWei * 100n) / plan.needMonWei)
        : 0;
    return (
      <Panel className="space-y-3" noTranslate>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        {positionsCard}
        <div>
          <p className="text-ink text-sm font-semibold">{t.short}</p>
          <p className="text-ink-faint mt-1 text-xs">{t.shortNote}</p>
        </div>
        {/* The number, not a vague "not yet". A hunter deciding whether to walk
            another hour deserves to know it is 295 MON and not 3. */}
        <div className="border-hull-line bg-hull-2/40 rounded-xl border p-3">
          <div className="text-ink-dim flex justify-between font-mono text-xs">
            <span>{t.have}</span>
            <span className="text-ink" translate="no">
              {monLabel(plan.haveMonWei)} MON
            </span>
          </div>
          <div className="text-ink-dim mt-1 flex justify-between font-mono text-xs">
            <span>{t.need}</span>
            <span className="text-spawn" translate="no">
              {monLabel(plan.needMonWei)} MON
            </span>
          </div>
          <div className="bg-hull-line mt-2 h-1.5 w-full overflow-hidden rounded-full">
            <div
              className="bg-spawn h-full rounded-full"
              style={{ width: `${Math.max(1, Math.min(100, pct))}%` }}
            />
          </div>
        </div>
        {/* The need above includes the savings cut, so lowering it lowers the need. */}
        {showSavings && savingsControl(false)}
        {showSavings && (
          <p className="text-ink-faint text-[11px]">{t.savingsShortHint}</p>
        )}
        <Link
          href="/hunt"
          className="border-hull-line text-ink flex min-h-12 w-full items-center justify-center rounded-2xl border px-5 text-sm font-medium"
        >
          {t.keepHunting}
        </Link>
        {/* Stated as a requirement, not just as today's gap. A hunter deciding
            whether this is worth walking for needs the entry price of the whole
            mechanic, not only how far off they happen to be this minute. */}
        <p className="text-ink-faint text-[11px] leading-snug">
          {t.reqNote.replace("{mon}", monLabel(plan.needMonWei))}
        </p>
      </Panel>
    );
  }

  // The swap line carries the NUMBER, not just the verb.
  //
  // Perpl will not take less than $10, so an ask below that floor is raised to
  // it — which is correct and unavoidable, and was invisible. On a wallet
  // holding $10.46, tapping "5%" sold 97% of it and the list still read "sell
  // MON for AUSD on Kuru's order book". The percentage is a request; this line
  // is what actually leaves the wallet, and the two are not always the same.
  const label: Record<string, string> = {
    swap:
      plan.swapMonWei > 0n
        ? `${t.stepSwap} — ${formatMon(plan.swapMonWei)} MON`
        : t.stepSwap,
    deposit: pending
      ? t.pendingDo.replace("{perpl}", ausdLabel(BigInt(pending.perplAusd6)))
      : t.stepDeposit,
    leash: t.stepLeash,
    trade: t.stepTrade,
  };

  // An open position doesn't stop a new order on the same side; it stops one
  // that would trade against it. The server refuses that too, but by then the
  // swap and the deposit would already have moved the money.
  const blocked = opensAgainst(positions, ONE_CLICK.market, side);

  return (
    <Panel className="space-y-3" noTranslate>
      <div>
        <h2 className="text-ink text-lg font-semibold">{t.title}</h2>
        <p className="text-ink-faint mt-1 text-xs">{t.lede}</p>
      </div>

      {positionsCard}

      {/* A swap that landed whose deposit did not. The press below finishes THAT
          deposit and swaps nothing. */}
      {pendingNote}

      {/* HOW MUCH, and WHICH WAY. Both were decided for the hunter before: the
          amount by whatever the venue's floor happened to be, and the direction
          by a constant that only ever said long. Neither is a choice this code
          is in a position to make — one is their money and the other is their
          opinion about the price. */}
      {!pending && pctControl}

      {showSavings && savingsControl(!swapQuote)}

      {sideControl}

      {/* What the press will do, BEFORE it is pressed. Three of these four
          steps move money and none can be undone, so the sequence is spelled
          out rather than hidden behind a verb. */}
      <div className="border-hull-line bg-hull-2/40 rounded-xl border p-3">
        <p className="text-ink-dim font-mono text-[11px] tracking-[0.18em] uppercase">
          {t.willDo}
        </p>
        <ol className="text-ink-dim mt-2 space-y-1 text-xs">
          {plan.steps.map((s, i) => (
            <li key={s}>
              {i + 1}. {label[s]}
            </li>
          ))}
        </ol>
        {/* What the swap will pay, from the route's own quote, and the least it
            will accept. Shown before the press so the number they agree to is
            the one the swap is held to. */}
        {swapQuote && (
          <div className="text-ink-dim mt-2 space-y-0.5 text-xs">
            <p>
              {t.swapExpect
                .replace("{expected}", ausdLabel(swapQuote.expectedAusd6))
                .replace("{mon}", monLabel(swapQuote.monWei))
                .replace(
                  "{route}",
                  swapQuote.route === "v4" ? t.routeV4 : t.routeDesk,
                )}
            </p>
            <p className="text-ink-faint">
              {t.swapMin.replace("{min}", ausdLabel(swapQuote.minAusd6))}
            </p>
            {/* The split, before the press: what stays in the wallet and what
                goes to Perpl. The wallet's existing AUSD is in neither. */}
            <p className="text-ink">
              {t.savingsSplit
                .replace("{savings}", ausdLabel(swapQuote.savingsAusd6))
                .replace("{perpl}", ausdLabel(swapQuote.perplAusd6))}
            </p>
            <p className="text-ink-faint">
              {t.savingsSplitMin.replace(
                "{perpl}",
                ausdLabel(swapQuote.minPerplAusd6),
              )}
            </p>
          </div>
        )}
      </div>

      {/* ONE LINE STAYS VISIBLE; the rest folds away.
          The screen was too busy and the detail was pushing the button down the
          page. But the material fact does not move behind a disclosure: a loss
          someone discovers by pressing is one they never agreed to. So the
          sentence that could change their mind is always on screen, and the
          reasoning behind it is one tap away for anyone who wants it. */}
      {/* Why the MON is staying put, when it is.
          The button says "put my MON to work" and a hunter holding MON that it
          is not touching deserves the reason unprompted — otherwise the label
          looks like a lie. It is Perpl's floor: below ten dollars there is no
          deposit to make, not a smaller one. */}
      {/* WHY the MON is staying put, and the two reasons are different.
          This said "Perpl refuses deposits under $10 and yours is worth less
          than that" to someone holding 1,767 MON — about $60. The sentence was
          written when the only reason not to swap was being too poor to; once a
          percentage could be chosen, not choosing one became the common reason
          and the old text became a false statement about someone's money. */}
      {balances.walletMonWei > 0n && plan.swapMonWei === 0n && (
        <p className="text-ink-faint text-[11px] leading-snug">
          {pct === null
            ? t.monUnchosen
            : plan.chosenTooSmall
              ? t.tooSmallToDeposit
              : t.monIdle}
        </p>
      )}

      <p className="text-alert text-xs leading-snug">{t.riskShort}</p>

      <Button
        onClick={async () => {
          // Never run a plan made for a previous setting.
          if (stale) return;
          setBusy(true);
          setResult(null);
          try {
            // One unlock. Every signature below comes from this account
            // without prompting again, which is what makes one press one press.
            const { account } = await signInAccount();
            const carry: Carry = {
              // A hunter who already has a live leash trades under it rather
              // than signing a second one; the plan omits the leash step for
              // exactly that case, so the digest has to come from the live one.
              digest: liveDigest,
              wentThroughOrderBook: null,
            };
            const runners = buildRunners({
              account,
              plan,
              ceilings: ONE_CLICK,
              market: ONE_CLICK.market,
              side,
              // The collateral that will be there once the steps above have
              // run, not what is there now.
              notionalUsd: Number(plan.orderNotional6) / 1e6,
              leverageX: ONE_CLICK.leverageX,
              carry,
              swapMinAusd6: swapQuote?.minAusd6,
              // Refuse, before anything is sent, a plan quoted for another
              // savings value than the one on screen now.
              expectSavingsBps: pending
                ? undefined
                : savingsBpsFromPct(savingsPct),
              pending,
              minOrder6: MIN_FILLABLE_6DP,
              onStep: (step) => setRunning(step),
            });
            const r = await runPlan(plan.steps, runners, (step, err) => {
              // The deposit has named reverts (account exists, short balance)
              // worth saying in words; the rest keep the raw message.
              if (step === "deposit") return explainDepositError(err, lang);
              const msg = String((err as { message?: string })?.message ?? err);
              return `${step}: ${msg}`;
            });
            setResult(r);
            // Always reload. After a failed deposit this is what turns the next
            // screen into "finish the deposit" instead of a fresh swap.
            await load();
          } catch (err) {
            setFailed(String((err as { message?: string })?.message ?? err));
          } finally {
            setRunning(null);
            setBusy(false);
          }
        }}
        // Adding to a long is fine; opening against it, or sizing with open
        // positions nobody could price, is not. The server refuses both too,
        // but by then the swap and deposit would already have moved the money.
        disabled={busy || blocked || stale}
      >
        {busy
          ? `${t.working}${running ? ` (${label[running]})` : ""}`
          : blocked
            ? lang === "es"
              ? "No se puede abrir ahora"
              : "Can't open right now"
            : stale
              ? t.updating
              : `${pending ? t.pendingButton : t.ready} $${ausdLabel(plan.orderNotional6)}`}
      </Button>

      {/* A partial run says where the money actually is. "Something went wrong"
          is not an acceptable sentence on a path that has already spent it. */}
      {result && !result.ok && (
        <Note tone="stop" title={t.failed}>
          <span className="block">
            {result.outcomes.find((o) => !o.ok)?.error ?? ""}
          </span>
          {strandedAfter(result, lang) && (
            <span className="mt-1 block">{strandedAfter(result, lang)}</span>
          )}
          {/* The swap is one atomic desk transaction, so a failed one leaves
              no USDC to finish converting — the MON is still in the wallet.
              Retrying on the swap screen shows the desk's own reason. */}
          {result.failedAt === "swap" && (
            <a href="/cota/swap" className="mt-2 block font-semibold underline">
              {lang === "es" ? "Cambiar MON a AUSD →" : "Swap MON to AUSD →"}
            </a>
          )}
        </Note>
      )}
      {result?.ok && (
        <Note tone="success" title={t.doneTitle}>
          {t.doneBody}
        </Note>
      )}

      <Disclosure title={t.riskTitle}>
        <p className="text-ink-dim text-xs leading-snug">{t.riskBody}</p>
        <p className="text-ink-dim text-xs leading-snug">{t.riskLeash}</p>
        <p className="text-ink-faint text-[11px] leading-snug">{t.riskNoLiq}</p>
      </Disclosure>

      {failed && <Note tone="warn">{`${t.failed}: ${failed}`}</Note>}
    </Panel>
  );
}

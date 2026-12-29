// Every word on the agent screens, in the app's two languages.

export type Lang = "en" | "es";

export const TEXT = {
  en: {
    board: "Board",
    on: "On",
    off: "Off",
    signIn: "Sign in with passkey",
    signedOut: "Sign in with your passkey to see your agent.",
    closed: "Real-money trading is closed for now.",
    needLimitTitle: "Sign your limit first",
    needLimit:
      "The agent trades inside the limit you sign on the board. Sign it there, then come back.",
    openBoard: "Open the board",
    watchOnly:
      "Watching only for now: it shows what it would buy and sends nothing.",
    // 8 the rule
    ruleTitle: "Let it trade for you",
    ruleSub: "It follows one rule that you sign. Nothing else.",
    theRule: "The rule",
    s1a: "Each hour, buy ",
    s1b: " of ",
    s2a: "Sell when BTC is up ",
    s3a: "If it is down, ",
    keepHolding: "keep holding",
    sellWhenUp: "Sell when it is up",
    oneAtATime: "One trade open at a time",
    inUse: (usd: string) => `${usd} in use`,
    tradesADay: "Buys a day",
    upTo: (n: number) => `up to ${n}`,
    stopsOn: "Stops by itself on",
    replayTitle: (h: number) => `This rule on the last ${h} hours`,
    soldTimes: (n: number) =>
      n === 0 ? "Sold nothing" : n === 1 ? "Sold once" : `Sold ${n} times`,
    boughtAgainAt: (p: string) => `Bought at ${p}`,
    stillOpen: "still open",
    ifThatSoldNow: "If that one sold now",
    replayNote:
      "Past prices, not a promise. A trade that is down can stay open for days.",
    replayWait: "Reading the last day of prices…",
    replayFailed:
      "Could not read the last day of prices. Signing waits until it can.",
    unreachable: "The trading service did not answer. This page keeps trying.",
    leftTitle: "A trade from the agent is still open",
    leftReleased: "not by itself",
    leftSell: (net: string) => `Sell it now and take ${net}`,
    notFilled: "The exchange did not fill the sale. Try again.",
    sellsAbove: (pct: string) =>
      `A sale goes out only when it is sure to clear your target, so BTC has to be about ${pct} above the buy.`,
    signStart: "Sign and start",
    signing: "Waiting for your passkey…",
    onePasskey:
      "One confirmation with your passkey. Turn it off whenever you like.",
    // the limit is over, or nearly
    endedTitle: "Your limit has ended",
    endedSub: (when: string) =>
      `It ended on ${when}. The agent stopped with it and buys nothing now.`,
    inactiveTitle: "Your limit is no longer active",
    inactiveSub:
      "It was stopped, or a newer one took its place. The agent buys nothing under it.",
    closingTitle: "Your limit is about to end",
    closingSub: (when: string) =>
      `It ends on ${when}. The agent has stopped buying.`,
    againTitle: "To trade again",
    again1:
      "Sign a new limit. You pick how long it lasts and the daily loss that stops trading.",
    again2: "Come back here and start the agent again.",
    againNote:
      "Nothing renews by itself. Each step is one confirmation with your passkey.",
    signNew: "Sign a new limit",
    signNewAfter: (time: string) => `You can sign a new one after ${time}`,
    endsSoon: (when: string) =>
      `Your limit ends on ${when}. The agent stops then, and a trade that is still open can no longer be sold from here.`,
    leftEnded:
      "Its limit is over, so Cota can no longer sell it, and a new limit does not sell it either. Unless you closed it there, it is still open in your own Hyperliquid account.",
    leftAfterSigning:
      "Its limit is over, so nothing can sell it right now. Sign a new limit, and you can then sell it here or let it wait for its price.",
    takeTitle: "A trade from your last limit is still open",
    takeWaits: "Waits for",
    takeWaitsProfit: "any profit",
    takeNote:
      "Your new limit cannot sell it until you sign for this trade. The agent buys nothing while it is open.",
    takeKeep: (p: string) => `Let it wait and sell at ${p}`,
    takeKeepProfit: "Let it wait and sell in profit",
    heldElsewhere: (usd: string) =>
      `Your account already holds ${usd} of BTC from another trade. The agent buys nothing until that is closed.`,
    tradeOpen:
      "You have a trade open. The agent starts buying once it has sold.",
    // 9 now
    holding: "Holding",
    needsRise: (n: string) => `BTC needs to rise ${n} before it sells.`,
    aboveSale: "At its sale price. It sells on the next check.",
    waiting: "Waiting for the hour",
    nextBuy: (t: string) => `It buys at ${t} if nothing is open.`,
    usedUp: (reset: string) =>
      `Today's buys are used up. It can buy again after ${reset}.`,
    sellsItselfAt: "Sells itself at",
    breakEven: "Break-even with fees",
    boughtAt: "Bought at",
    btcNow: "BTC now",
    ifSoldNow: "If sold now, after fees",
    openFor: "Open for",
    tradesToday: (reset: string) => `Buys today (resets ${reset})`,
    of: "of",
    nextBuyRow: "Next buy",
    whatItDid: "What it did",
    nothingYet: "Nothing yet. Its first buy is at the next full hour.",
    evHeld: "Looked. Still below the sale price, so it held.",
    evBought: (usd: string, p: string) => `Bought ${usd} of BTC at ${p}.`,
    evSold: (p: string, net: string) => `Sold at ${p}. Kept ${net} after fees.`,
    evSoldPlain: (p: string) => `Sold at ${p}.`,
    evRefused: "Tried to buy. The exchange or your limit refused it.",
    evWould: "Would have bought here. Watching only.",
    seeRecord: "See the whole record",
    turnOff: "Turn it off",
    checksEvery: (s: number) => `It checks the price every ${s} seconds.`,
    // 10 record
    recordTitle: "Its record",
    recordSub: "Every trade the agent made, after fees.",
    kept: "Kept from sales",
    openIfSold: "Open, if sold now",
    bothCount:
      "Both numbers count. Sales look good while a trade that is down waits unsold.",
    trades: "Trades",
    noTrades: "No trades yet.",
    openFor2: (d: string) => `Open for ${d}`,
    soldAfter: (d: string) => `Sold after ${d}`,
    to: "to",
    now: "now",
    timesChecked: "Times it checked",
    timesTraded: "Orders since start",
    feesPaid: "Fees paid so far",
    runningSince: "Running since",
    seeOnHl: "See these trades on Hyperliquid",
    backToAgent: "Back to the agent",
    // 11 off
    offTitle: "Turn it off",
    offSubOpen:
      "It stops buying right away. One trade is still open, so choose what happens to it.",
    offSubFlat: "It stops buying right away. Nothing is open.",
    keepTitle: "Keep holding it",
    keepBody: (p: string, d: string) =>
      `It still sells itself at ${p}. After ${d} we can no longer sell it for you.`,
    sellTitle: "Sell it now",
    sellBody: (net: string, usd: string) =>
      `You take ${net} after fees and the ${usd} is free again.`,
    mineTitle: "Leave it to me",
    mineBody: "Nothing sells by itself. You sell it from this page.",
    stopsBuying: "Stops buying",
    rightNow: "now",
    signedLimit: "Your signed limit",
    staysEnds: (d: string) => `stays, ends ${d}`,
    moneyInHl: "Money in Hyperliquid",
    staysYours: (usd: string) => `stays yours, ${usd}`,
    offKeep: "Turn off and keep holding",
    offSell: "Turn off and sell now",
    offMine: "Turn off and leave it to me",
    offFlat: "Turn it off",
    leaveOn: "Leave it on",
    sellFailed:
      "The agent is off, but the exchange did not fill the sale. Sell it below.",
    // Viky link
    vikyTitle: "Link to Viky",
    vikySub:
      "Paste the code from Viky to link this wallet's Hyperliquid account to your Viky card. One signature, no transaction.",
    vikyCodeLabel: "Viky link code",
    vikyCheckBtn: "Check code",
    vikyChecking: "Checking code…",
    vikyConfirmTitle: "Check before you sign",
    vikyCardRow: "Viky card",
    vikyAccountRow: "Viky account",
    vikyAskedFrom: "Asked from",
    vikyWalletRow: "Signing wallet",
    vikyMainWalletNote:
      "Signs with your main Mera passkey wallet — not the Mandate trading key.",
    vikyMessageLabel: "Exact message you will sign",
    vikyMessageSummary:
      "Links this wallet's Hyperliquid account to this Viky card. Moves no funds or positions.",
    vikyPermanentWarn:
      "Permanent link: this cannot be undone. Check the Viky card above before you sign. It moves no funds and no positions.",
    vikySignBtn: "Sign with Face ID & link",
    vikySigning: "Waiting for Face ID…",
    vikyCancel: "Cancel",
    vikyDoneTitle: "Linked to Viky",
    vikyDoneBody:
      "Your main wallet's Hyperliquid account is linked. Go back to Viky in your browser — it moves on by itself.",
    vikyDoneReset: "Done",
    vikyExpired:
      "This code expired or was not found. Ask for a fresh code on Viky and try again.",
    vikyWrongWallet: (expected: string, actual: string) =>
      `Face ID opened ${actual} instead of your main wallet ${expected}. Pick your main Hunt passkey and try again.`,
    vikyFailed: "Could not finish linking to Viky. Try again in a moment.",
  },
  es: {
    board: "Tablero",
    on: "Activo",
    off: "Apagado",
    signIn: "Entrar con passkey",
    signedOut: "Entra con tu passkey para ver tu agente.",
    closed: "Las operaciones con dinero real están cerradas por ahora.",
    needLimitTitle: "Primero firma tu límite",
    needLimit:
      "El agente opera dentro del límite que firmas en el tablero. Fírmalo ahí y vuelve.",
    openBoard: "Abrir el tablero",
    watchOnly:
      "Por ahora solo observa: muestra lo que compraría y no envía nada.",
    ruleTitle: "Deja que opere por ti",
    ruleSub: "Sigue una sola regla que tú firmas. Nada más.",
    theRule: "La regla",
    s1a: "Cada hora, compra ",
    s1b: " de ",
    s2a: "Vende cuando BTC suba ",
    s3a: "Si baja, ",
    keepHolding: "sigue esperando",
    sellWhenUp: "Vende cuando suba",
    oneAtATime: "Una operación abierta a la vez",
    inUse: (usd: string) => `${usd} en uso`,
    tradesADay: "Compras al día",
    upTo: (n: number) => `hasta ${n}`,
    stopsOn: "Se detiene sola el",
    replayTitle: (h: number) => `Esta regla en las últimas ${h} horas`,
    soldTimes: (n: number) =>
      n === 0 ? "No vendió" : n === 1 ? "Vendió una vez" : `Vendió ${n} veces`,
    boughtAgainAt: (p: string) => `Compró a ${p}`,
    stillOpen: "sigue abierta",
    ifThatSoldNow: "Si esa se vendiera ahora",
    replayNote:
      "Precios pasados, no una promesa. Una operación en baja puede seguir abierta por días.",
    replayWait: "Leyendo los precios del último día…",
    replayFailed:
      "No se pudieron leer los precios del último día. La firma espera hasta que se pueda.",
    unreachable:
      "El servicio de operaciones no respondió. Esta página sigue intentando.",
    leftTitle: "Una operación del agente sigue abierta",
    leftReleased: "no se vende sola",
    leftSell: (net: string) => `Venderla ahora y quedarte con ${net}`,
    notFilled: "El exchange no completó la venta. Intenta de nuevo.",
    sellsAbove: (pct: string) =>
      `La venta sale solo cuando es seguro que supera tu meta, así que BTC tiene que estar cerca de ${pct} arriba de la compra.`,
    signStart: "Firmar y empezar",
    signing: "Esperando tu passkey…",
    onePasskey: "Una confirmación con tu passkey. Apágalo cuando quieras.",
    endedTitle: "Tu límite terminó",
    endedSub: (when: string) =>
      `Terminó el ${when}. El agente se detuvo con él y ya no compra nada.`,
    inactiveTitle: "Tu límite ya no está activo",
    inactiveSub:
      "Se detuvo, o uno más nuevo tomó su lugar. El agente no compra nada con él.",
    closingTitle: "Tu límite está por terminar",
    closingSub: (when: string) =>
      `Termina el ${when}. El agente ya dejó de comprar.`,
    againTitle: "Para volver a operar",
    again1:
      "Firma un límite nuevo. Tú eliges cuánto dura y la pérdida diaria que lo detiene.",
    again2: "Vuelve aquí y enciende el agente otra vez.",
    againNote:
      "Nada se renueva solo. Cada paso es una confirmación con tu passkey.",
    signNew: "Firmar un límite nuevo",
    signNewAfter: (time: string) =>
      `Puedes firmar uno nuevo después de las ${time}`,
    endsSoon: (when: string) =>
      `Tu límite termina el ${when}. El agente se detiene entonces, y una operación que siga abierta ya no se podrá vender desde aquí.`,
    leftEnded:
      "Su límite terminó, así que Cota ya no puede venderla, y un límite nuevo tampoco la vende. Si no la cerraste ahí, sigue abierta en tu propia cuenta de Hyperliquid.",
    leftAfterSigning:
      "Su límite terminó, así que nada puede venderla en este momento. Firma un límite nuevo y podrás venderla aquí o dejar que espere su precio.",
    takeTitle: "Una operación de tu último límite sigue abierta",
    takeWaits: "Espera",
    takeWaitsProfit: "cualquier ganancia",
    takeNote:
      "Tu límite nuevo no puede venderla hasta que firmes por esta operación. El agente no compra nada mientras siga abierta.",
    takeKeep: (p: string) => `Dejar que espere y venda a ${p}`,
    takeKeepProfit: "Dejar que espere y venda con ganancia",
    heldElsewhere: (usd: string) =>
      `Tu cuenta ya tiene ${usd} de BTC de otra operación. El agente no compra nada hasta que se cierre.`,
    tradeOpen:
      "Tienes una operación abierta. El agente empieza a comprar cuando se venda.",
    holding: "Esperando",
    needsRise: (n: string) => `BTC tiene que subir ${n} para que venda.`,
    aboveSale: "En su precio de venta. Vende en la próxima revisión.",
    waiting: "Esperando la hora",
    nextBuy: (t: string) => `Compra a las ${t} si no hay nada abierto.`,
    usedUp: (reset: string) =>
      `Las compras de hoy se acabaron. Puede volver a comprar tras el reinicio (${reset}).`,
    sellsItselfAt: "Se vende sola a",
    breakEven: "Sin pérdida con comisiones",
    boughtAt: "Comprada a",
    btcNow: "BTC ahora",
    ifSoldNow: "Si se vende ahora, con comisiones",
    openFor: "Abierta desde hace",
    tradesToday: (reset: string) => `Compras hoy (reinicia ${reset})`,
    of: "de",
    nextBuyRow: "Próxima compra",
    whatItDid: "Lo que hizo",
    nothingYet:
      "Nada todavía. Su primera compra es a la próxima hora en punto.",
    evHeld: "Revisó. Sigue debajo del precio de venta, así que esperó.",
    evBought: (usd: string, p: string) => `Compró ${usd} de BTC a ${p}.`,
    evSold: (p: string, net: string) =>
      `Vendió a ${p}. Quedaron ${net} después de comisiones.`,
    evSoldPlain: (p: string) => `Vendió a ${p}.`,
    evRefused: "Intentó comprar. El exchange o tu límite lo rechazó.",
    evWould: "Aquí habría comprado. Solo observa.",
    seeRecord: "Ver todo el historial",
    turnOff: "Apagarlo",
    checksEvery: (s: number) => `Revisa el precio cada ${s} segundos.`,
    recordTitle: "Su historial",
    recordSub: "Cada operación del agente, después de comisiones.",
    kept: "Ganado en ventas",
    openIfSold: "Abierta, si se vende ahora",
    bothCount:
      "Los dos números cuentan. Las ventas se ven bien mientras una operación en baja espera sin venderse.",
    trades: "Operaciones",
    noTrades: "Sin operaciones todavía.",
    openFor2: (d: string) => `Abierta hace ${d}`,
    soldAfter: (d: string) => `Vendida tras ${d}`,
    to: "a",
    now: "ahora",
    timesChecked: "Veces que revisó",
    timesTraded: "Órdenes desde el inicio",
    feesPaid: "Comisiones pagadas",
    runningSince: "Activo desde",
    seeOnHl: "Ver estas operaciones en Hyperliquid",
    backToAgent: "Volver al agente",
    offTitle: "Apagarlo",
    offSubOpen:
      "Deja de comprar de inmediato. Queda una operación abierta, así que elige qué pasa con ella.",
    offSubFlat: "Deja de comprar de inmediato. No hay nada abierto.",
    keepTitle: "Seguir esperando",
    keepBody: (p: string, d: string) =>
      `Se sigue vendiendo sola a ${p}. Después del ${d} ya no podemos venderla por ti.`,
    sellTitle: "Venderla ahora",
    sellBody: (net: string, usd: string) =>
      `Te quedas con ${net} después de comisiones y los ${usd} quedan libres.`,
    mineTitle: "Déjamela a mí",
    mineBody: "Nada se vende solo. Tú la vendes desde esta página.",
    stopsBuying: "Deja de comprar",
    rightNow: "ahora",
    signedLimit: "Tu límite firmado",
    staysEnds: (d: string) => `sigue, termina el ${d}`,
    moneyInHl: "Dinero en Hyperliquid",
    staysYours: (usd: string) => `sigue siendo tuyo, ${usd}`,
    offKeep: "Apagar y seguir esperando",
    offSell: "Apagar y vender ahora",
    offMine: "Apagar y dejármela",
    offFlat: "Apagarlo",
    leaveOn: "Dejarlo activo",
    sellFailed:
      "El agente está apagado, pero el exchange no completó la venta. Véndela abajo.",
    // Vínculo con Viky
    vikyTitle: "Vincular con Viky",
    vikySub:
      "Pega el código de Viky para vincular la cuenta de Hyperliquid de esta billetera a tu tarjeta de Viky. Una firma, sin transacción.",
    vikyCodeLabel: "Código de Viky",
    vikyCheckBtn: "Verificar código",
    vikyChecking: "Verificando código…",
    vikyConfirmTitle: "Revisa antes de firmar",
    vikyCardRow: "Tarjeta de Viky",
    vikyAccountRow: "Cuenta de Viky",
    vikyAskedFrom: "Pedido desde",
    vikyWalletRow: "Billetera que firma",
    vikyMainWalletNote:
      "Firma con tu billetera principal de passkey Mera — no con la llave de trading de Mandate.",
    vikyMessageLabel: "Mensaje exacto que vas a firmar",
    vikyMessageSummary:
      "En español: vincula la cuenta de Hyperliquid de esta billetera a esta tarjeta de Viky. No mueve fondos ni posiciones.",
    vikyPermanentWarn:
      "Vínculo permanente: esto no se puede deshacer. Revisa la tarjeta de Viky arriba antes de firmar. No mueve fondos ni posiciones.",
    vikySignBtn: "Firmar con Face ID y vincular",
    vikySigning: "Esperando Face ID…",
    vikyCancel: "Cancelar",
    vikyDoneTitle: "Vinculado con Viky",
    vikyDoneBody:
      "La cuenta de Hyperliquid de tu billetera principal ya está vinculada. Vuelve a Viky en tu navegador — avanza solo.",
    vikyDoneReset: "Listo",
    vikyExpired:
      "Este código expiró o no existe. Pide un código nuevo en Viky e intenta de nuevo.",
    vikyWrongWallet: (expected: string, actual: string) =>
      `Face ID abrió ${actual} en vez de tu billetera principal ${expected}. Elige tu passkey principal de Hunt e intenta de nuevo.`,
    vikyFailed: "No se pudo completar el vínculo con Viky. Intenta en un momento.",
  },
} as const;

export type Words = (typeof TEXT)[Lang];

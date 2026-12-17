// Perpl is closing: trading ends 2026-12-17 and withdrawals end 2027-01-31.
//
// From here Cota opens nothing new on Perpl: no enrolment, no deposit, no
// opening order, by hand or by the agent. Everything that gets money OUT stays
// exactly as it was: closing a position (/api/cota/close), the agent's
// closes, the account read, history and reconcile.
//
// Trading moves to Hyperliquid through Mandate. Until that ships, this is the
// honest state of the product, and it is one constant so that it is one edit
// to lift.
export const PERPL_CLOSED_TO_NEW_ORDERS = true;

/** The refusal code every blocked route returns; lib/cota/denial-text.ts words it. */
export const VENUE_CLOSED = "venue_closed" as const;

export const SUNSET_TEXT = {
  en: {
    title: "Trading is moving to Hyperliquid",
    body: "Perpl is shutting down, so Cota no longer opens new trades, takes deposits or enrols keys there. You can still close a position you already hold, and you can withdraw your money from Perpl in Perpl's own app until 31 January 2027.",
    next: "Trading on Hyperliquid is coming to Cota. Chip Board and spot are not affected.",
  },
  es: {
    title: "El trading se muda a Hyperliquid",
    body: "Perpl va a cerrar, así que Cota ya no abre operaciones nuevas, ni recibe depósitos, ni registra llaves ahí. Todavía puedes cerrar una posición que ya tengas, y puedes retirar tu dinero de Perpl en la app de Perpl hasta el 31 de enero de 2027.",
    next: "El trading en Hyperliquid llegará pronto a Cota. Chip Board y spot no cambian.",
  },
} as const;

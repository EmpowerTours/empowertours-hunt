"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { formatEther, type Hex } from "viem";
import { useAuthSlot } from "@/app/providers";
import { RealMoneyGate } from "@/components/cota/RealMoneyAccess";
import { SignInPrompt } from "@/components/auth/SignInPrompt";
import { LanguageSwitch } from "@/components/hunt/LanguageSwitch";
import { Button, Note, Panel } from "@/components/ui/primitives";
import { signInAccount } from "@/lib/auth/passkey";
import { parseAusd } from "@/lib/cota/deposit";
import { publicClient } from "@/lib/cota/swap";
import {
  earned,
  explainSaveError,
  formatSaved,
  formatSavedNearest,
  ledgerKey,
  nextLedger,
  ratePercent,
  readSavings,
  save,
  SAVE_ASSETS,
  takeOut,
  yearlyEarnings,
  type SaveAsset,
  type SaveLedger,
  type Savings,
} from "@/lib/cota/aave";

// ---------------------------------------------------------------------------
// Save AUSD or USDC on Aave.
//
// The AUSD screens (swap, bridge, on-ramp) used to end at a Perpl deposit.
// Perpl closed, so this is where that AUSD goes instead: lent on Aave v3 from
// the hunter's own wallet, earning Aave's rate, out again in one transaction.
// USDC works the same way and paid more when this was built.
//
// Two views, as in the approved mock: the form to put money in, and "Your
// savings" once something is there. Every transaction is signed here with the
// passkey and goes straight to Aave; see lib/cota/aave.ts.
// ---------------------------------------------------------------------------

type Lang = "es" | "en";
type View = "save" | "savings";
type Phase = "idle" | "busy" | "error";

const ASSETS = Object.keys(SAVE_ASSETS) as SaveAsset[];

const T = {
  en: {
    back: "Cota",
    saveTitle: (a: string) => `Save your ${a}`,
    saveLede:
      "Lend it on Aave and earn interest. It stays in your wallet's name, and only your passkey can take it out.",
    savingsTitle: "Your savings",
    savingsLede:
      "On Aave, in your wallet's name. Take it out whenever you like.",
    signIn: "Sign in to save",
    inWallet: (a: string) => `${a} in your wallet`,
    saved: "Saved on Aave",
    rate: "Rate today",
    perYear: (p: string) => `${p}% a year`,
    onAmount: (n: string, a: string) => `On ${n} ${a}`,
    aboutYear: (n: string, a: string) => `about ${n} ${a} a year`,
    rateNote:
      "The rate moves with how much others borrow. Aave sets it, not Cota.",
    toSave: (a: string) => `${a} to save`,
    toTake: (a: string) => `${a} to take out`,
    max: "Max",
    twoSteps:
      "Two confirmations with your passkey: allow Aave to take it, then deposit it. Gas is paid in MON, so keep about 0.05 MON.",
    risk: "This is not a bank deposit. If Aave fails or is hacked, this money can be lost. Cota does not hold it or guarantee it.",
    saveCta: (n: string, a: string) => `Save ${n} ${a}`,
    takeCta: (n: string, a: string) => `Take out ${n} ${a}`,
    saveMore: "Save more",
    seeSavings: "See my savings",
    earned: "Earned so far",
    since: "Saved since",
    gas: "MON for gas",
    oneStep:
      "One confirmation with your passkey. It arrives in your wallet in the same transaction, as long as Aave has it on hand, which it normally does.",
    working: "Confirm with your passkey…",
    closed: "Aave is not taking deposits of this token right now.",
    savedOk: "Saved.",
    takenOk: "Back in your wallet.",
    viewTx: "See it on Monadscan",
    readFail: "Could not read Aave right now. Try again in a moment.",
  },
  es: {
    back: "Cota",
    saveTitle: (a: string) => `Guarda tu ${a}`,
    saveLede:
      "Préstalo en Aave y gana intereses. Queda a nombre de tu cartera, y solo tu passkey puede sacarlo.",
    savingsTitle: "Tus ahorros",
    savingsLede: "En Aave, a nombre de tu cartera. Sácalo cuando quieras.",
    signIn: "Inicia sesión para guardar",
    inWallet: (a: string) => `${a} en tu cartera`,
    saved: "Guardado en Aave",
    rate: "Tasa de hoy",
    perYear: (p: string) => `${p}% al año`,
    onAmount: (n: string, a: string) => `Con ${n} ${a}`,
    aboutYear: (n: string, a: string) => `unos ${n} ${a} al año`,
    rateNote:
      "La tasa cambia según cuánto piden prestado otros. La fija Aave, no Cota.",
    toSave: (a: string) => `${a} a guardar`,
    toTake: (a: string) => `${a} a sacar`,
    max: "Máx",
    twoSteps:
      "Dos confirmaciones con tu passkey: permitir que Aave lo tome y luego depositarlo. El gas se paga en MON, así que deja unos 0.05 MON.",
    risk: "Esto no es un depósito bancario. Si Aave falla o lo hackean, este dinero se puede perder. Cota no lo guarda ni lo garantiza.",
    saveCta: (n: string, a: string) => `Guardar ${n} ${a}`,
    takeCta: (n: string, a: string) => `Sacar ${n} ${a}`,
    saveMore: "Guardar más",
    seeSavings: "Ver mis ahorros",
    earned: "Ganado hasta ahora",
    since: "Guardado desde",
    gas: "MON para gas",
    oneStep:
      "Una confirmación con tu passkey. Llega a tu cartera en la misma transacción, mientras Aave lo tenga disponible, que es lo normal.",
    working: "Confirma con tu passkey…",
    closed: "Aave no está recibiendo depósitos de esta moneda ahora.",
    savedOk: "Guardado.",
    takenOk: "De vuelta en tu cartera.",
    viewTx: "Verlo en Monadscan",
    readFail: "No se pudo leer Aave ahora. Intenta de nuevo en un momento.",
  },
} as const;

function loadLedger(wallet: string, asset: SaveAsset): SaveLedger | null {
  try {
    const raw = window.localStorage.getItem(ledgerKey(wallet, asset));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SaveLedger>;
    if (typeof v.net !== "string" || !/^\d+$/.test(v.net)) return null;
    if (typeof v.since !== "number" || !Number.isFinite(v.since)) return null;
    return { net: v.net, since: v.since };
  } catch {
    return null;
  }
}

function storeLedger(
  wallet: string,
  asset: SaveAsset,
  ledger: SaveLedger | null,
) {
  try {
    const key = ledgerKey(wallet, asset);
    if (ledger) window.localStorage.setItem(key, JSON.stringify(ledger));
    else window.localStorage.removeItem(key);
  } catch {
    // The ledger is a convenience; without it "Earned so far" is not shown.
  }
}

/** One read of the wallet's position and gas, or null when the chain did not answer. */
async function readAll(
  asset: SaveAsset,
  wallet: `0x${string}`,
): Promise<{ s: Savings; gas: bigint } | null> {
  try {
    const [s, gas] = await Promise.all([
      readSavings(asset, wallet),
      publicClient().getBalance({ address: wallet }),
    ]);
    return { s, gas };
  } catch {
    return null;
  }
}

function Row({ k, v, good }: { k: string; v: string; good?: boolean }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-ink-dim">{k}</span>
      <span className={`font-mono ${good ? "text-phosphor" : "text-ink"}`}>
        {v}
      </span>
    </div>
  );
}

function AmountField({
  id,
  label,
  asset,
  value,
  maxLabel,
  disabled,
  onChange,
  onMax,
}: {
  id: string;
  label: string;
  asset: SaveAsset;
  value: string;
  maxLabel: string;
  disabled: boolean;
  onChange: (v: string) => void;
  onMax: () => void;
}) {
  return (
    <label htmlFor={id} className="block space-y-1.5">
      <span className="text-ink-dim text-xs">{label}</span>
      <span className="border-hull-line bg-hull-2 flex min-h-13 items-center gap-2 rounded-xl border px-3">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          className="text-ink min-w-0 flex-1 bg-transparent font-mono text-xl outline-none"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))}
        />
        <span className="text-ink-dim text-sm">{asset}</span>
        <button
          type="button"
          className="border-phosphor/40 text-phosphor rounded-lg border px-2.5 py-1 text-sm font-semibold"
          disabled={disabled}
          onClick={onMax}
        >
          {maxLabel}
        </button>
      </span>
    </label>
  );
}

function SaveScreen() {
  const lang: Lang = useLocale() === "es" ? "es" : "en";
  const t = T[lang];
  const auth = useAuthSlot();
  const wallet =
    auth.status === "signed-in" ? (auth.walletAddress as `0x${string}`) : null;

  const [asset, setAsset] = useState<SaveAsset>("AUSD");
  const [data, setData] = useState<{ asset: SaveAsset; s: Savings } | null>(
    null,
  );
  const [mon, setMon] = useState<bigint | null>(null);
  const [ledger, setLedger] = useState<SaveLedger | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [amount, setAmount] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [okText, setOkText] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hex | null>(null);

  // Shows a fresh read, or the failure to get one. Returns what it showed.
  const show = useCallback(
    (read: { s: Savings; gas: bigint } | null, of: SaveAsset, who: string) => {
      setReadFailed(read === null);
      if (!read) return null;
      setData({ asset: of, s: read.s });
      setMon(read.gas);
      setLedger(loadLedger(who, of));
      return read.s;
    },
    [],
  );

  useEffect(() => {
    if (!wallet) return;
    let alive = true;
    void readAll(asset, wallet).then((read) => {
      if (!alive) return;
      const s = show(read, asset, wallet);
      // The first read picks the view: savings if there are any, else the form.
      if (s) setView((v) => v ?? (s.saved > 0n ? "savings" : "save"));
    });
    return () => {
      alive = false;
    };
  }, [asset, wallet, show]);

  const s = data && data.asset === asset ? data.s : null;
  const shown: View = view ?? "save";
  const busy = phase === "busy";
  const limit = s ? (shown === "save" ? s.wallet : s.saved) : 0n;
  const typed = parseAusd(amount);
  // The saved headline is rounded to the cent, so "5.00" can be a hair more
  // than is there (4.999999). Taking out within a cent of everything means
  // everything.
  const parsed =
    shown !== "save" &&
    typed !== null &&
    typed > limit &&
    typed - limit < 10_000n
      ? limit
      : typed;
  const amountOk = parsed !== null && parsed > 0n && parsed <= limit;

  const pick = (next: SaveAsset) => {
    if (busy || next === asset) return;
    setAsset(next);
    setView(null);
    setAmount("");
    setPhase("idle");
    setMessage(null);
    setOkText(null);
    setTxHash(null);
  };

  const go = async () => {
    if (!wallet || !s || parsed === null || !amountOk) return;
    setPhase("busy");
    setMessage(null);
    setOkText(null);
    setTxHash(null);
    try {
      const { account } = await signInAccount();
      if (shown === "save") {
        const r = await save(account, asset, parsed);
        const next = nextLedger(loadLedger(wallet, asset), r.amount);
        storeLedger(wallet, asset, next);
        setTxHash(r.txHash);
        setOkText(t.savedOk);
        setView("savings");
      } else {
        const r = await takeOut(account, asset, parsed);
        const next = nextLedger(loadLedger(wallet, asset), -parsed, r.all);
        storeLedger(wallet, asset, next);
        setTxHash(r.txHash);
        setOkText(t.takenOk);
        if (r.all) setView("save");
      }
      setAmount("");
      setPhase("idle");
      show(await readAll(asset, wallet), asset, wallet);
    } catch (err) {
      setMessage(explainSaveError(err, lang));
      setPhase("error");
      show(await readAll(asset, wallet), asset, wallet);
    }
  };

  const rate = s ? ratePercent(s.rateRay).toFixed(2) : "…";
  const gain = s ? earned(s.saved, ledger) : null;

  return (
    <main className="safe-top safe-bottom text-ink mx-auto flex min-h-dvh max-w-md flex-col gap-4 px-4 py-6">
      <a href="/cota" className="text-ink-dim w-fit text-sm hover:underline">
        ← {t.back}
      </a>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {shown === "save" ? t.saveTitle(asset) : t.savingsTitle}
          </h1>
          <p className="text-ink-dim mt-1 text-sm">
            {shown === "save" ? t.saveLede : t.savingsLede}
          </p>
        </div>
        <LanguageSwitch className="shrink-0" />
      </header>

      {!wallet ? (
        <Panel className="space-y-3">
          <SignInPrompt label={t.signIn} />
        </Panel>
      ) : (
        <>
          <div className="flex gap-2" role="group" aria-label="token">
            {ASSETS.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={a === asset}
                disabled={busy}
                onClick={() => pick(a)}
                className={`min-h-11 flex-1 rounded-xl border text-sm font-semibold ${
                  a === asset
                    ? "border-phosphor text-phosphor"
                    : "border-hull-line text-ink-dim"
                }`}
              >
                {a}
              </button>
            ))}
          </div>

          {readFailed && <Note tone="warn">{t.readFail}</Note>}

          {shown === "save" ? (
            <>
              <Panel className="space-y-2">
                <Row
                  k={t.inWallet(asset)}
                  v={s ? `${formatSaved(s.wallet)} ${asset}` : "…"}
                />
                <Row
                  k={t.saved}
                  v={s ? `${formatSaved(s.saved)} ${asset}` : "…"}
                />
              </Panel>
              <Panel className="space-y-2">
                <Row k={t.rate} v={t.perYear(rate)} good />
                {s && parsed !== null && parsed > 0n && (
                  <Row
                    k={t.onAmount(formatSaved(parsed), asset)}
                    v={t.aboutYear(
                      formatSaved(yearlyEarnings(parsed, s.rateRay)),
                      asset,
                    )}
                  />
                )}
                <p className="text-ink-faint text-xs">{t.rateNote}</p>
              </Panel>
              <AmountField
                id="save-amount"
                label={t.toSave(asset)}
                asset={asset}
                value={amount}
                maxLabel={t.max}
                disabled={busy || !s}
                onChange={setAmount}
                onMax={() => s && setAmount(formatSaved(s.wallet, 6))}
              />
              {s && !s.open ? (
                <Note tone="warn">{t.closed}</Note>
              ) : (
                <Note>{t.twoSteps}</Note>
              )}
              <Note tone="warn">{t.risk}</Note>
            </>
          ) : (
            <>
              <Panel className="space-y-2">
                <p className="text-ink-dim text-xs">{t.saved}</p>
                <p className="text-ink font-mono text-3xl font-bold">
                  {s ? formatSavedNearest(s.saved) : "…"}{" "}
                  <span className="text-ink-dim text-base">{asset}</span>
                </p>
                {gain !== null && (
                  <Row
                    k={t.earned}
                    v={`+${formatSaved(gain, 4)} ${asset}`}
                    good
                  />
                )}
                <Row k={t.rate} v={t.perYear(rate)} />
                {ledger && (
                  <Row
                    k={t.since}
                    v={new Date(ledger.since).toLocaleDateString(
                      lang === "es" ? "es-MX" : "en-GB",
                      { day: "numeric", month: "short", year: "numeric" },
                    )}
                  />
                )}
              </Panel>
              <Panel className="space-y-2">
                <Row
                  k={t.inWallet(asset)}
                  v={s ? `${formatSaved(s.wallet)} ${asset}` : "…"}
                />
                <Row
                  k={t.gas}
                  v={
                    mon === null
                      ? "…"
                      : `${Number(formatEther(mon)).toFixed(2)} MON`
                  }
                />
              </Panel>
              <AmountField
                id="take-amount"
                label={t.toTake(asset)}
                asset={asset}
                value={amount}
                maxLabel={t.max}
                disabled={busy || !s}
                onChange={setAmount}
                onMax={() => s && setAmount(formatSaved(s.saved, 6))}
              />
              <p className="text-ink-faint text-xs leading-snug">{t.oneStep}</p>
            </>
          )}

          {message && (
            <div role="alert">
              <Note tone="stop">{message}</Note>
            </div>
          )}
          {okText && (
            <div role="status">
              <Note tone="success">
                {okText}{" "}
                {txHash && (
                  <a
                    href={`https://monadscan.com/tx/${txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {t.viewTx}
                  </a>
                )}
              </Note>
            </div>
          )}

          <div className="flex-1" />
          <Button
            disabled={
              busy || !amountOk || (shown === "save" && s?.open === false)
            }
            onClick={() => void go()}
          >
            {busy
              ? t.working
              : shown === "save"
                ? t.saveCta(
                    parsed && parsed > 0n ? formatSaved(parsed) : "",
                    asset,
                  )
                : t.takeCta(
                    parsed && parsed > 0n ? formatSaved(parsed, 4) : "",
                    asset,
                  )}
          </Button>
          {shown === "savings" ? (
            <Button
              tone="ghost"
              disabled={busy}
              onClick={() => {
                setView("save");
                setAmount("");
              }}
            >
              {t.saveMore}
            </Button>
          ) : (
            s &&
            s.saved > 0n && (
              <Button
                tone="ghost"
                disabled={busy}
                onClick={() => {
                  setView("savings");
                  setAmount("");
                }}
              >
                {t.seeSavings}
              </Button>
            )
          )}
        </>
      )}
    </main>
  );
}

export default function SavePage() {
  return (
    <RealMoneyGate>
      <SaveScreen />
    </RealMoneyGate>
  );
}

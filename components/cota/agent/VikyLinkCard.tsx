"use client";

import { useState } from "react";
import { getAddress } from "viem";
import { explainPasskeyError, signInAccount } from "@/lib/auth/passkey";
import {
  VikyApiError,
  VikyWalletMismatchError,
  extractVikyCode,
  isValidVikyCode,
  openVikyLinkCode,
  signAndSubmitVikyLink,
  vikyHyperliquidStatement,
  type VikyLinkRequest,
} from "@/lib/cota/viky";
import css from "./Agent.module.css";
import type { Lang, Words } from "./text";

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function askedAgo(iso: string | undefined, lang: Lang): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return lang === "es" ? "hace un momento" : "just now";
  if (mins === 1) return lang === "es" ? "hace 1 min" : "1 min ago";
  return lang === "es" ? `hace ${mins} min` : `${mins} min ago`;
}

export function VikyLinkCard({
  wallet,
  t,
  lang,
}: {
  wallet: string;
  t: Words;
  lang: Lang;
}) {
  const [input, setInput] = useState("");
  const [opened, setOpened] = useState<VikyLinkRequest | null>(null);
  const [busy, setBusy] = useState<"opening" | "signing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const checksumWallet = getAddress(wallet);
  const formattedCode = extractVikyCode(input);
  const codeReady = isValidVikyCode(formattedCode);

  async function onCheck(e: React.FormEvent) {
    e.preventDefault();
    if (!codeReady || busy) return;
    setError(null);
    setBusy("opening");
    try {
      const req = await openVikyLinkCode(formattedCode);
      setOpened(req);
    } catch (err) {
      if (err instanceof VikyApiError && err.gone) {
        setError(t.vikyExpired);
      } else {
        setError(err instanceof Error ? err.message : t.vikyFailed);
      }
    } finally {
      setBusy(null);
    }
  }

  async function onSign() {
    if (!opened || busy) return;
    setError(null);
    setBusy("signing");
    try {
      await signAndSubmitVikyLink({
        code: opened.code,
        vikyAccount: opened.account,
        expectedWallet: checksumWallet,
        openPasskey: async () => {
          const passkey = await signInAccount();
          return {
            address: passkey.account.address,
            signMessage: (message) => passkey.account.signMessage({ message }),
            end: () => passkey.session.end(),
          };
        },
      });
      setDone(true);
    } catch (err) {
      if (err instanceof VikyWalletMismatchError) {
        setError(t.vikyWrongWallet(shortAddr(err.expected), shortAddr(err.actual)));
      } else if (err instanceof VikyApiError) {
        if (err.gone) {
          setOpened(null);
          setError(t.vikyExpired);
        } else {
          setError(err.message);
        }
      } else {
        setError(explainPasskeyError(err) || t.vikyFailed);
      }
    } finally {
      setBusy(null);
    }
  }

  function onReset() {
    setInput("");
    setOpened(null);
    setError(null);
    setDone(false);
  }

  if (done && opened) {
    return (
      <section className={css.card} aria-label={t.vikyTitle}>
        <div className={css.cardTitle}>{t.vikyDoneTitle}</div>
        <p className={css.note}>{t.vikyDoneBody}</p>
        <div className={css.row}>
          <span>{t.vikyCardRow}</span>
          <span>
            {opened.cardName ? `${opened.cardName} · ` : ""}
            {shortAddr(opened.account)}
          </span>
        </div>
        <div className={css.row}>
          <span>{t.vikyWalletRow}</span>
          <span>{shortAddr(checksumWallet)}</span>
        </div>
        <button type="button" className={css.ghostQuiet} onClick={onReset}>
          {t.vikyDoneReset}
        </button>
      </section>
    );
  }

  if (opened) {
    const statement = vikyHyperliquidStatement(opened.account);
    const ago = askedAgo(opened.askedAt, lang);
    const fromText =
      opened.from?.browser && opened.from?.device
        ? `${opened.from.browser} · ${opened.from.device}${ago ? ` · ${ago}` : ""}`
        : ago;

    return (
      <section className={`${css.card} ${css.cardHot}`} aria-label={t.vikyTitle}>
        <div className={css.cardTitle}>{t.vikyConfirmTitle}</div>
        <div className={css.row}>
          <span>{t.vikyCardRow}</span>
          <span>
            {opened.cardName
              ? opened.cardName
              : opened.cardId !== null
                ? `#${opened.cardId}`
                : shortAddr(opened.account)}
          </span>
        </div>
        <div className={css.row}>
          <span>{t.vikyAccountRow}</span>
          <span>{shortAddr(opened.account)}</span>
        </div>
        {fromText && (
          <div className={css.row}>
            <span>{t.vikyAskedFrom}</span>
            <span>{fromText}</span>
          </div>
        )}
        <div className={css.row}>
          <span>{t.vikyWalletRow}</span>
          <span>{shortAddr(checksumWallet)}</span>
        </div>
        <div className={css.note}>{t.vikyMainWalletNote}</div>

        <div className={css.label}>{t.vikyMessageLabel}</div>
        <div className={css.vikyMsg} data-testid="viky-statement">
          {statement}
        </div>
        {lang === "es" && <div className={css.note}>{t.vikyMessageSummary}</div>}

        <div className={css.vikyWarn} role="note">
          {t.vikyPermanentWarn}
        </div>

        {error && (
          <div className={css.error} role="alert">
            {error}
          </div>
        )}

        <button
          type="button"
          className={css.cta}
          disabled={busy !== null}
          onClick={onSign}
        >
          {busy === "signing" ? t.vikySigning : t.vikySignBtn}
        </button>
        <button
          type="button"
          className={css.ghostQuiet}
          disabled={busy !== null}
          onClick={onReset}
        >
          {t.vikyCancel}
        </button>
      </section>
    );
  }

  return (
    <section className={css.card} aria-label={t.vikyTitle}>
      <div className={css.cardTitle}>{t.vikyTitle}</div>
      <div className={css.note}>{t.vikySub}</div>
      <form className={css.vikyForm} onSubmit={onCheck}>
        <input
          type="text"
          className={css.vikyInput}
          aria-label={t.vikyCodeLabel}
          placeholder="XXXX-XXXX"
          value={input}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            setError(null);
            setInput(extractVikyCode(e.target.value));
          }}
        />
        {error && (
          <div className={css.error} role="alert">
            {error}
          </div>
        )}
        <button
          type="submit"
          className={css.ghost}
          disabled={!codeReady || busy !== null}
        >
          {busy === "opening" ? t.vikyChecking : t.vikyCheckBtn}
        </button>
      </form>
    </section>
  );
}

"use client";

import { useEffect, useState } from "react";
import css from "./ChipBoard.module.css";

// The player's public name on the Chip Board standings.
//
// Opt-in, and the server is the judge of what is allowed
// (app/api/chipboard/profile): this only asks, shows the answer, and tells the
// board to reload when a name was saved.

type Lang = "es" | "en";

const T = {
  en: {
    label: "Your name on the board",
    placeholder: "3-16 letters, digits or _",
    save: "Save",
    saving: "Saving",
    hide: "Hide my name",
    shown: (a: string) => `You appear as ${a}.`,
    hidden: "You appear as an anonymous player.",
    format: "Use 3 to 16 letters, digits or _.",
    reserved: "That name is reserved. Pick another.",
    taken: "Someone already has that name. Pick another.",
    slow: "Too many tries. Wait a moment and save again.",
    failed: "The name was not saved. Try again.",
  },
  es: {
    label: "Tu nombre en la tabla",
    placeholder: "3-16 letras, números o _",
    save: "Guardar",
    saving: "Guardando",
    hide: "Ocultar mi nombre",
    shown: (a: string) => `Apareces como ${a}.`,
    hidden: "Apareces como jugador anónimo.",
    format: "Usa de 3 a 16 letras, números o _.",
    reserved: "Ese nombre está reservado. Elige otro.",
    taken: "Alguien ya tiene ese nombre. Elige otro.",
    slow: "Demasiados intentos. Espera un momento y guarda otra vez.",
    failed: "El nombre no se guardó. Inténtalo de nuevo.",
  },
} as const;

interface Profile {
  alias: string | null;
  listed: boolean;
}

interface ChipBoardNameProps {
  lang: Lang;
  /** Only ask the server once the board itself is signed in and live. */
  ready: boolean;
  /** Called after a save, so the standings reload with the new name. */
  onSaved: () => void;
}

export function ChipBoardName({ lang, ready, onSaved }: ChipBoardNameProps) {
  const t = T[lang];
  const [profile, setProfile] = useState<Profile | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void (async () => {
      try {
        const r = await fetch("/api/chipboard/profile", { cache: "no-store" });
        if (!r.ok || !alive) return;
        const p = (await r.json()) as Profile;
        setProfile(p);
        setDraft(p.alias ?? "");
      } catch {
        /* the editor stays hidden; the board works without a name */
      }
    })();
    return () => {
      alive = false;
    };
  }, [ready]);

  if (!profile) return null;

  async function save(listed: boolean) {
    const alias = draft.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(alias)) {
      setProblem(t.format);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const r = await fetch("/api/chipboard/profile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ alias, listed }),
      });
      if (r.ok) {
        setProfile((await r.json()) as Profile);
        onSaved();
        return;
      }
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      setProblem(
        r.status === 409
          ? t.taken
          : r.status === 429
            ? t.slow
            : body.error === "that name is reserved"
              ? t.reserved
              : r.status === 400
                ? t.format
                : t.failed,
      );
    } catch {
      setProblem(t.failed);
    } finally {
      setBusy(false);
    }
  }

  const shown = profile.listed && profile.alias;
  return (
    <form
      className={css.name}
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
    >
      <label htmlFor="chipboard-name">{t.label}</label>
      <div className={css.nameRow}>
        <input
          id="chipboard-name"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t.placeholder}
          maxLength={16}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={busy}
        />
        <button type="submit" disabled={busy}>
          {busy ? t.saving : t.save}
        </button>
      </div>
      <div className={css.nameState} role="status">
        {problem ?? (shown ? t.shown(profile.alias!) : t.hidden)}
      </div>
      {shown ? (
        <button
          type="button"
          className={css.nameHide}
          disabled={busy}
          onClick={() => void save(false)}
        >
          {t.hide}
        </button>
      ) : null}
    </form>
  );
}

"use client";

// Active trading permissions that the signed-in user can still revoke.

import { useEffect, useState } from "react";
import { Panel } from "@/components/ui/primitives";

interface CotaRow {
  id: string;
  markets: string[];
  digest: string;
  maxNotionalUsdE6: string;
  maxLeverageX100: string;
  notAfter: string;
  revokedAt: string | null;
}

export function LeashHistory({ lang }: { lang: "es" | "en" }) {
  const [rows, setRows] = useState<CotaRow[] | null>(null);
  const markRevoked = (digest: string) =>
    setRows((prev) =>
      prev === null
        ? prev
        : prev.map((r) =>
            r.digest === digest
              ? { ...r, revokedAt: new Date().toISOString() }
              : r,
          ),
    );
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/cota");
        if (!res.ok) return;
        const body = (await res.json()) as { cotas?: CotaRow[] };
        if (live) setRows(body.cotas ?? []);
      } catch {
        // Leave null; nothing to show rather than an error on a history panel.
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const active = (rows ?? []).filter(
    (r) => r.revokedAt === null && new Date(r.notAfter) > new Date(),
  );
  if (active.length === 0) return null;

  return (
    <Panel className="space-y-3">
      <h2 className="text-ink text-sm font-semibold">
        {lang === "es"
          ? "Permisos de operación activos"
          : "Active trading permissions"}
      </h2>
      <ul className="space-y-2">
        {active.map((r) => (
          <LeashRow key={r.id} row={r} lang={lang} onRevoked={markRevoked} />
        ))}
      </ul>
    </Panel>
  );
}

// Diagnostics is the only screen that lists all active permissions.
function LeashRow({
  row,
  lang,
  onRevoked,
}: {
  row: CotaRow;
  lang: "es" | "en";
  onRevoked: (digest: string) => void;
}) {
  // Two taps, because it cannot be undone — the same shape the trade screen
  // uses, and for the same reason.
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const live = row.revokedAt === null && new Date(row.notAfter) > new Date();
  const maxUsd = (Number(row.maxNotionalUsdE6) / 1e6).toLocaleString("en-US", {
    maximumFractionDigits: 2,
  });
  const lev = Number(row.maxLeverageX100) / 100;
  const until = new Date(row.notAfter).toLocaleDateString(
    lang === "es" ? "es-MX" : "en-US",
    { month: "short", day: "numeric" },
  );

  const revoke = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetch("/api/cota/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ digest: row.digest }),
      });
      const body = (await res.json()) as { revoked?: boolean; error?: string };
      if (!res.ok || !body.revoked) {
        setFailed(body.error ?? "failed");
        return;
      }
      onRevoked(row.digest);
    } catch (e) {
      setFailed(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  const marketList =
    row.markets.length > 0
      ? row.markets.join(", ")
      : lang === "es"
        ? "ninguno"
        : "none";
  return (
    <li className="border-hull-line flex items-center justify-between gap-3 rounded-xl border px-3 py-2">
      <div className="min-w-0">
        <div className="text-ink truncate text-sm">
          {marketList} · <span translate="no">${maxUsd}</span> ·{" "}
          <span translate="no">{lev}x</span>
        </div>
        <div className="text-ink-faint text-[11px]">
          {lang === "es" ? "Vence " : "Expires "}{until}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {live &&
          (armed ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void revoke()}
                disabled={busy}
                className="text-alert text-[11px] font-semibold underline disabled:opacity-50"
              >
                {busy
                  ? lang === "es"
                    ? "Revocando…"
                    : "Revoking…"
                  : lang === "es"
                    ? "Confirmar"
                    : "Confirm"}
              </button>
              <button
                type="button"
                onClick={() => setArmed(false)}
                disabled={busy}
                className="text-ink-faint text-[11px] underline"
              >
                {lang === "es" ? "No" : "No"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setArmed(true)}
              className="text-ink-dim text-[11px] underline underline-offset-2"
            >
              {lang === "es" ? "Revocar" : "Revoke"}
            </button>
          ))}
        {failed && <span className="text-alert text-[10px]">{failed}</span>}
      </div>
    </li>
  );
}

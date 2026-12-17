import { Note } from "@/components/ui/primitives";
import { SUNSET_TEXT } from "@/lib/cota/sunset";

/** Shown wherever Cota used to open something on Perpl. See lib/cota/sunset.ts. */
export function PerplSunsetNotice({ lang }: { lang: "es" | "en" }) {
  const t = SUNSET_TEXT[lang];
  return (
    <Note tone="warn" title={t.title}>
      <p>{t.body}</p>
      <p className="mt-2">{t.next}</p>
    </Note>
  );
}

/** A whole page reduced to the notice and the way back. */
export function PerplSunsetPage({ lang }: { lang: "es" | "en" }) {
  return (
    <main className="safe-top safe-bottom text-ink mx-auto flex min-h-dvh max-w-md flex-col gap-4 px-4 py-6">
      <a href="/cota" className="text-ink-dim w-fit text-sm hover:underline">
        ← Cota
      </a>
      <PerplSunsetNotice lang={lang} />
    </main>
  );
}

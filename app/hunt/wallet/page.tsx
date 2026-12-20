import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ProgressPanel } from "./ProgressPanel";
import { CotaEntry } from "./CotaEntry";
import { Collectibles } from "./Collectibles";
import { ReferralPanel } from "./ReferralPanel";
import { isCotaHost } from "@/lib/host";

export const metadata: Metadata = { title: "Progress" };
export const dynamic = "force-dynamic";

export default async function WalletPage() {
  // The hunt wallet (game progress, back-to-hunt) is not served on cota.
  if (await isCotaHost()) redirect("/cota");
  const t = await getTranslations();
  return (
    <main className="safe-top safe-bottom mx-auto flex w-full max-w-md flex-col gap-4 px-4 pb-6">
      <header className="flex items-center justify-between gap-3 pt-2">
        <h1 className="text-ink text-2xl font-bold">
          {t("wallet.progressTitle")}
        </h1>
        <Link
          href="/hunt"
          className="border-hull-line text-ink-dim flex min-h-11 items-center rounded-xl border px-3 font-mono text-xs tracking-widest uppercase"
        >
          {t("nav.hunts")}
        </Link>
      </header>

      <CotaEntry />
      <ProgressPanel />
      <Collectibles />
      <ReferralPanel />
    </main>
  );
}

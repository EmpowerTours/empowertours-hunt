import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/hourly/Hourly.module.css";

// Signing the limit a trade must stay inside. This route used to enrol a Perpl
// trading key; on Hyperliquid the limit, the trading key and the fee approval
// are one passkey prompt inside the board, which asks for them whenever no live
// limit exists (and for money first, if the account is empty).
//
// `?next=agent` comes from the agent page when its limit is over: once the new
// one is signed, the player lands back there to start the agent again. Only
// that one word is read; anything else stays on the board.

export const metadata: Metadata = { title: "Cota · Sign your limits" };

export default async function EnrollPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = (await searchParams).next;
  return (
    <>
      <HourlyFonts />
      <HourlyBoard
        start="sign"
        signedHref={next === "agent" ? "/cota/agent" : undefined}
        back={
          <a href="/cota" className={css.back}>
            ← Cota
          </a>
        }
      />
    </>
  );
}

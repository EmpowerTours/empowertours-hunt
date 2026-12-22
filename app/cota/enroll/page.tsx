import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/hourly/Hourly.module.css";

// Signing the limit a trade must stay inside. This route used to enrol a Perpl
// trading key; on Hyperliquid the limit, the trading key and the fee approval
// are one passkey prompt inside the board, which asks for them whenever no live
// limit exists (and for money first, if the account is empty).

export const metadata: Metadata = { title: "Cota · Sign your limits" };

export default function EnrollPage() {
  return (
    <>
      <HourlyFonts />
      <HourlyBoard
        back={
          <a href="/cota" className={css.back}>
            ← Cota
          </a>
        }
      />
    </>
  );
}

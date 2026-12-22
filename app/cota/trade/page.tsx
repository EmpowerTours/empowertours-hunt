import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/hourly/Hourly.module.css";

// Trading on Cota is Hyperliquid through Mandate. This route used to be the
// Perpl order screen; it now opens the same board as /cota/hourly, so an old
// link or bookmark lands on the live product.

export const metadata: Metadata = { title: "Cota · Trade" };

export default function TradePage() {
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

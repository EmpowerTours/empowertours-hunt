import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/hourly/Hourly.module.css";

// Cota Hourly Board: one pick is one real BTC trade on Hyperliquid, inside a
// limit the player signed. See components/cota/hourly/HourlyBoard.tsx.

export const metadata: Metadata = { title: "Cota Hourly Board" };

export default function HourlyPage() {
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

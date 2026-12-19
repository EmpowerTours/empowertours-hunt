import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import css from "@/components/cota/hourly/Hourly.module.css";

// Cota Hourly Board: one pick is one real BTC trade on Hyperliquid, inside a
// limit the player signed. See components/cota/hourly/HourlyBoard.tsx.

// Loaded the way the Chip Board loads them; see app/cota/chips/page.tsx for why
// next/font is not used.
const FONTS =
  "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,600;12..96,800&family=JetBrains+Mono:wght@500;700&display=swap";

export const metadata: Metadata = { title: "Cota Hourly Board" };

export default function HourlyPage() {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="stylesheet" href={FONTS} precedence="default" />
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

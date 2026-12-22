import type { Metadata } from "next";
import { HourlyBoard } from "@/components/cota/hourly/HourlyBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/hourly/Hourly.module.css";

// Funding the Hyperliquid account. This route used to deposit AUSD into Perpl;
// it now opens the board on its funding screen: USDC from Base, Arbitrum,
// Ethereum or Monad, bridged to the player's Hyperliquid balance.

export const metadata: Metadata = { title: "Cota · Fund your trading account" };

export default function DepositPage() {
  return (
    <>
      <HourlyFonts />
      <HourlyBoard
        start="fund"
        back={
          <a href="/cota" className={css.back}>
            ← Cota
          </a>
        }
      />
    </>
  );
}

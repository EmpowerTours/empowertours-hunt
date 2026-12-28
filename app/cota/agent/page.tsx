import type { Metadata } from "next";
import { AgentBoard } from "@/components/cota/agent/AgentBoard";
import { HourlyFonts } from "@/components/cota/hourly/HourlyFonts";
import css from "@/components/cota/agent/Agent.module.css";

// The Cota agent: buys BTC on the hour inside the limit signed on the board,
// and holds each trade to a profit target. The rule runs in Mandate.

export const metadata: Metadata = { title: "Cota · Agent" };

export default function AgentPage() {
  return (
    <>
      <HourlyFonts />
      <AgentBoard
        back={
          <a href="/cota" className={css.back}>
            ← Cota
          </a>
        }
      />
    </>
  );
}

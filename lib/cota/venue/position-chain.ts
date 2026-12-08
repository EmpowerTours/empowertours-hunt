// ---------------------------------------------------------------------------
// One open position, read straight from the Perpl exchange contract.
//
// The venue's position frame carries size, entry and leverage but nothing a
// hunter needs to judge a losing position: the collateral it holds, the funding
// it owes, the exchange's own mark. getPositionV2 returns all of them. Checked
// on chain against account 5273 on 2026-12-08: deposit $35.258209, pnl
// -$19.586808 (price -$19.259544, funding -$0.327264), 1,680 lots at $0.019329.
//
// Read only. A failed read is not an error the screen shows: the card falls back
// to what the venue frame has (position-card.ts).
// ---------------------------------------------------------------------------

import { parseAbi } from "viem";
import { PERPL_EXCHANGE_ADDRESS } from "../deposit";

export const POSITION_ABI = parseAbi([
  "function getPositionV2(uint256 perpId, uint256 accountId) view returns ((uint256 accountId,uint256 nextNodeId,uint256 prevNodeId,uint8 positionType,uint256 depositCNS,uint256 pricePNS,uint256 lotLNS,uint256 entryBlock,int256 pnlCNS,int256 deltaPnlCNS,int256 premiumPnlCNS,uint256 priceResiduePNSQ16) positionInfo, uint256 markPricePNS, bool markPriceValid)",
]);

/** What the exchange says about one position, in USD. */
export interface ChainPosition {
  lots: number;
  entryUsd: number;
  /** Collateral posted to the position itself. */
  depositUsd: number;
  /** Unrealized PnL, funding included. */
  pnlUsd: number;
  /** Funding part of pnlUsd (negative = owed). */
  fundingUsd: number;
  /** The exchange's mark, or null when it flags it invalid. */
  markUsd: number | null;
}

export interface ChainReader {
  readContract(args: never): Promise<unknown>;
}

/**
 * The position on `perpId`, or null when there is none or it cannot be read.
 * `priceDecimals` is the market's (6 for MON); collateral is AUSD at 6.
 */
export async function readChainPosition(
  pub: ChainReader,
  perpId: number,
  accountId: number,
  priceDecimals: number,
): Promise<ChainPosition | null> {
  try {
    const [pos, markPNS, valid] = (await pub.readContract({
      address: PERPL_EXCHANGE_ADDRESS,
      abi: POSITION_ABI,
      functionName: "getPositionV2",
      args: [BigInt(perpId), BigInt(accountId)],
    } as never)) as readonly [
      {
        depositCNS: bigint;
        pricePNS: bigint;
        lotLNS: bigint;
        pnlCNS: bigint;
        premiumPnlCNS: bigint;
      },
      bigint,
      boolean,
    ];
    if (pos.lotLNS === 0n) return null;
    const px = 10 ** priceDecimals;
    return {
      lots: Number(pos.lotLNS),
      entryUsd: Number(pos.pricePNS) / px,
      depositUsd: Number(pos.depositCNS) / 1e6,
      pnlUsd: Number(pos.pnlCNS) / 1e6,
      fundingUsd: Number(pos.premiumPnlCNS) / 1e6,
      markUsd: valid && markPNS > 0n ? Number(markPNS) / px : null,
    };
  } catch {
    return null;
  }
}

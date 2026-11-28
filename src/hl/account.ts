import { infoCall } from "./client";
import type { HlEnv } from "../types";

export interface PerpPositionState {
  coin: string;
  szi: number; // bertanda: >0 long, <0 short
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  marginUsed: number;
  leverageType: string;
  leverageValue: number;
  liquidationPx: number | null;
  returnOnEquity: number;
}

export interface SpotBalance {
  coin: string;
  total: number;
  hold: number;
  entryNtl: number;
}

export interface AccountState {
  mode: string; // hasil userAbstraction, atau "default" jika gagal dibaca
  perpEquityUsd: number;
  perpAvailableUsd: number;
  spotUsdcAvailableUsd: number;
  positions: PerpPositionState[];
  spotBalances: SpotBalance[];
}

/**
 * Docs: di bawah unified account / portfolio margin, saldo trading (spot+perp) bersumber dari
 * spotClearinghouseState, bukan clearinghouseState. Pada mode lain keduanya terpisah.
 */
export async function getAccountState(env: HlEnv, user: string): Promise<AccountState> {
  let mode = "default";
  try {
    const m: any = await infoCall(env, "userAbstraction", (c) => (c as any).userAbstraction({ user }));
    if (typeof m === "string") mode = m;
  } catch {
    /* biarkan "default" */
  }
  const [perp, spot]: any[] = await Promise.all([
    infoCall(env, "clearinghouseState", (c) => (c as any).clearinghouseState({ user })),
    infoCall(env, "spotClearinghouseState", (c) => (c as any).spotClearinghouseState({ user })),
  ]);
  const balances: SpotBalance[] = (spot?.balances ?? []).map((b: any) => ({
    coin: b.coin, total: Number(b.total), hold: Number(b.hold), entryNtl: Number(b.entryNtl),
  }));
  const usdc = balances.find((b) => b.coin === "USDC");
  const spotUsdcAvail = usdc ? Math.max(0, usdc.total - usdc.hold) : 0;
  const unified = mode === "unifiedAccount" || mode === "portfolioMargin";
  const positions: PerpPositionState[] = (perp?.assetPositions ?? []).map((ap: any) => {
    const p = ap.position;
    return {
      coin: p.coin,
      szi: Number(p.szi),
      entryPx: Number(p.entryPx),
      positionValue: Number(p.positionValue),
      unrealizedPnl: Number(p.unrealizedPnl),
      marginUsed: Number(p.marginUsed),
      leverageType: p.leverage?.type,
      leverageValue: Number(p.leverage?.value),
      liquidationPx: p.liquidationPx === null || p.liquidationPx === undefined ? null : Number(p.liquidationPx),
      returnOnEquity: Number(p.returnOnEquity),
    };
  });
  return {
    mode,
    perpEquityUsd: unified ? (usdc?.total ?? 0) : Number(perp?.marginSummary?.accountValue ?? 0),
    perpAvailableUsd: unified ? spotUsdcAvail : Number(perp?.withdrawable ?? 0),
    spotUsdcAvailableUsd: spotUsdcAvail,
    positions,
    spotBalances: balances,
  };
}

export interface FillSummary {
  closedPnl: number;
  fees: number;
  count: number;
}

/** Jumlahkan closedPnl dan fee dari fill untuk satu koin sejak waktu tertentu. */
export async function sumFills(env: HlEnv, user: string, coin: string, sinceMs: number): Promise<FillSummary> {
  const raw: any[] = await infoCall(env, "userFillsByTime", (c) => (c as any).userFillsByTime({ user, startTime: sinceMs }));
  let closedPnl = 0, fees = 0, count = 0;
  for (const f of raw) {
    if (f.coin !== coin) continue;
    closedPnl += Number(f.closedPnl);
    fees += Number(f.fee);
    count++;
  }
  return { closedPnl, fees, count };
}

// Aturan exit deterministik (analog state.js::updatePnlAndCheckExits milik Meridian):
// stop loss, hard take profit, trailing take profit dengan konfirmasi peak, batas waktu tahan,
// jarak ke likuidasi (perp), dan funding yang merugikan (perp).
import type { PositionSide } from "../types";

export interface ExitConfig {
  stopLossPct: number; // % pergerakan harga yang merugikan
  takeProfitPct: number; // 0 = nonaktif
  trailing: { enabled: boolean; triggerPct: number; dropPct: number };
  maxHoldHours: number; // 0 = nonaktif
  minLiqDistancePct: number; // 0 = nonaktif (hanya perp)
  maxAdverseFundingPerHour: number; // 0 = nonaktif (hanya perp); contoh 0.0005 = 0.05%/jam
}

export interface ExitState {
  side: PositionSide;
  entryPx: number;
  openedAtMs: number;
  slPct: number; // SL efektif posisi ini (bisa lebih ketat dari config)
  peakPnlPct: number;
  pendingPeakPnlPct: number | null;
  trailingActive: boolean;
}

export interface ExitTick {
  markPx: number;
  nowMs: number;
  liqPx?: number | null;
  fundingPerHour?: number | null; // rate funding per jam dari metaAndAssetCtxs
}

export interface ExitDecision {
  action: "HOLD" | "CLOSE";
  reason?: string;
  pnlPct: number;
  next: ExitState;
}

export function pnlPctOf(side: PositionSide, entryPx: number, markPx: number): number {
  const dir = side === "LONG" ? 1 : -1;
  return (dir * (markPx - entryPx)) / entryPx * 100;
}

export function evaluateExit(s: ExitState, cfg: ExitConfig, t: ExitTick): ExitDecision {
  const pnl = pnlPctOf(s.side, s.entryPx, t.markPx);
  const next: ExitState = { ...s };

  // --- peak tracking dengan konfirmasi (analog queuePeakConfirmation di Meridian) ---
  // Peak baru baru dianggap sah jika bertahan di dua pembacaan berurutan.
  if (pnl > next.peakPnlPct) {
    if (next.pendingPeakPnlPct !== null) {
      next.peakPnlPct = Math.max(next.peakPnlPct, Math.min(next.pendingPeakPnlPct, pnl));
    }
    next.pendingPeakPnlPct = pnl;
  } else {
    next.pendingPeakPnlPct = null;
  }
  if (cfg.trailing.enabled && !next.trailingActive && next.peakPnlPct >= cfg.trailing.triggerPct) {
    next.trailingActive = true;
  }

  const close = (reason: string): ExitDecision => ({ action: "CLOSE", reason, pnlPct: pnl, next });

  // 1) jarak ke likuidasi (perp)
  if (cfg.minLiqDistancePct > 0 && t.liqPx && t.liqPx > 0) {
    const dist = (Math.abs(t.markPx - t.liqPx) / t.markPx) * 100;
    if (dist <= cfg.minLiqDistancePct) return close(`liq_distance ${dist.toFixed(2)}%`);
  }
  // 2) stop loss
  if (pnl <= -next.slPct) return close(`stop_loss ${pnl.toFixed(2)}%`);
  // 3) hard take profit
  if (cfg.takeProfitPct > 0 && pnl >= cfg.takeProfitPct) return close(`take_profit ${pnl.toFixed(2)}%`);
  // 4) trailing take profit
  if (cfg.trailing.enabled && next.trailingActive && pnl <= next.peakPnlPct - cfg.trailing.dropPct) {
    return close(`trailing_tp peak=${next.peakPnlPct.toFixed(2)}% now=${pnl.toFixed(2)}%`);
  }
  // 5) funding merugikan (long membayar saat funding > 0; short membayar saat funding < 0)
  if (cfg.maxAdverseFundingPerHour > 0 && typeof t.fundingPerHour === "number") {
    const adverse = s.side === "LONG" ? t.fundingPerHour : -t.fundingPerHour;
    if (adverse >= cfg.maxAdverseFundingPerHour) return close(`adverse_funding ${t.fundingPerHour}`);
  }
  // 6) batas waktu tahan
  if (cfg.maxHoldHours > 0 && t.nowMs - s.openedAtMs >= cfg.maxHoldHours * 3600_000) {
    return close(`max_hold ${cfg.maxHoldHours}h`);
  }
  return { action: "HOLD", pnlPct: pnl, next };
}

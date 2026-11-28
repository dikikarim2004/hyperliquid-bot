export type Outcome = "good" | "neutral" | "poor" | "bad";

/** Klasifikasi hasil berdasarkan return terhadap notional dan jarak SL posisi. */
export function classifyOutcome(pnlPctOfNotional: number, slPct: number): Outcome {
  if (pnlPctOfNotional >= 1) return "good";
  if (pnlPctOfNotional > -0.3) return "neutral";
  if (pnlPctOfNotional > -0.8 * slPct) return "poor";
  return "bad";
}

export function buildLessonText(p: {
  strategy: string; market: string; side: string; coin: string; pnlPct: number; reason: string; hours: number; signals?: any;
}): string {
  const s = p.signals ?? {};
  const sig = [s.change24hPct != null ? `24h ${Number(s.change24hPct).toFixed(1)}%` : null,
    s.dayNtlVlm != null ? `vol24h $${Math.round(s.dayNtlVlm)}` : null,
    s.fundingPerHour != null ? `funding/jam ${s.fundingPerHour}` : null,
    s.spreadPct != null ? `spread ${Number(s.spreadPct).toFixed(2)}%` : null].filter(Boolean).join(", ");
  return `${p.strategy} ${p.side} ${p.market} ${p.coin}: ${p.pnlPct.toFixed(2)}% dalam ${p.hours.toFixed(1)} jam, ditutup karena ${p.reason}. Sinyal saat masuk: ${sig || "n/a"}.`;
}


import type { Candle } from "./types";

export function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const s = values.slice(-period).reduce((a, b) => a + b, 0);
  return s / period;
}

/** EMA dengan seed SMA. Mengembalikan nilai EMA terakhir. */
export function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/** RSI Wilder. */
export function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgG = gain / period;
  let avgL = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
    avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (avgL === 0) return 100;
  const rs = avgG / avgL;
  return 100 - 100 / (1 + rs);
}

/** ATR Wilder. */
export function atr(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].c;
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
  }
  let a = trs.slice(0, period).reduce((x, y) => x + y, 0) / period;
  for (let i = period; i < trs.length; i++) a = (a * (period - 1) + trs[i]) / period;
  return a;
}

/** Rasio volume candle terakhir terhadap rata-rata `lookback` candle sebelumnya. */
export function volumeRatio(candles: Candle[], lookback = 20): number | null {
  if (candles.length < lookback + 1) return null;
  const last = candles[candles.length - 1].v;
  const prev = candles.slice(-lookback - 1, -1);
  const avg = prev.reduce((a, b) => a + b.v, 0) / prev.length;
  if (avg === 0) return null;
  return last / avg;
}

export interface IndicatorSummary {
  lastClose: number;
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  atr14: number | null;
  atrPct: number | null;
  volumeRatio20: number | null;
  trend: "up" | "down" | "flat" | "unknown";
  changeLast10Pct: number | null;
}

export function summarize(candles: Candle[]): IndicatorSummary | null {
  if (candles.length === 0) return null;
  const closes = candles.map((c) => c.c);
  const last = closes[closes.length - 1];
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const a = atr(candles, 14);
  let trend: IndicatorSummary["trend"] = "unknown";
  if (e20 !== null && e50 !== null) {
    if (e20 > e50 && last > e20) trend = "up";
    else if (e20 < e50 && last < e20) trend = "down";
    else trend = "flat";
  }
  const ref10 = closes.length > 10 ? closes[closes.length - 11] : null;
  return {
    lastClose: last,
    ema20: e20,
    ema50: e50,
    rsi14: rsi(closes, 14),
    atr14: a,
    atrPct: a !== null ? (a / last) * 100 : null,
    volumeRatio20: volumeRatio(candles, 20),
    trend,
    changeLast10Pct: ref10 ? ((last - ref10) / ref10) * 100 : null,
  };
}

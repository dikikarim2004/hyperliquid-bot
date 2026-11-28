export interface SizingInput {
  equityUsd: number; // ekuitas yang dipakai sebagai dasar risiko
  availableUsd: number; // saldo yang bisa dipakai sebagai margin / pembelian
  riskPerTradePct: number; // % ekuitas yang boleh hilang jika SL kena
  slPct: number; // jarak stop loss dalam % harga
  leverage: number; // 1 untuk spot
  maxPositionNotionalUsd: number;
  minOrderNotionalUsd: number;
}

export interface SizingResult {
  notionalUsd: number;
  marginUsd: number;
  reason?: string;
}

export function computeNotional(i: SizingInput): SizingResult {
  if (i.slPct <= 0) return { notionalUsd: 0, marginUsd: 0, reason: "slPct harus > 0" };
  if (i.equityUsd <= 0 || i.availableUsd <= 0) return { notionalUsd: 0, marginUsd: 0, reason: "saldo tidak cukup" };
  const riskUsd = (i.equityUsd * i.riskPerTradePct) / 100;
  const riskBased = riskUsd / (i.slPct / 100);
  const capByAvailable = i.availableUsd * i.leverage * 0.95; // sisakan 5% buffer
  const notional = Math.min(riskBased, i.maxPositionNotionalUsd, capByAvailable);
  if (notional < i.minOrderNotionalUsd) {
    return { notionalUsd: 0, marginUsd: 0, reason: "below_min_notional" };
  }
  return { notionalUsd: notional, marginUsd: notional / i.leverage };
}

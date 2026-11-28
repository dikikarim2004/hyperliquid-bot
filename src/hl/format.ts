// Aturan tick/lot size Hyperliquid (docs: for-developers/api/tick-and-lot-size):
//  - Harga: maksimum 5 angka signifikan, dan tidak lebih dari (MAX_DECIMALS - szDecimals) angka desimal,
//    dengan MAX_DECIMALS = 6 untuk perp dan 8 untuk spot. Harga bilangan bulat selalu valid.
//  - Ukuran (size): dibulatkan ke szDecimals milik aset.
//  - Untuk signing, trailing zero harus dibuang.
import type { MarketType } from "../types";

const MAX_DECIMALS: Record<MarketType, number> = { PERP: 6, SPOT: 8 };

export function stripZeros(s: string): string {
  if (!s.includes(".")) return s;
  return s.replace(/0+$/, "").replace(/\.$/, "");
}

/** Bulatkan ke bawah ke szDecimals supaya tidak pernah melebihi saldo/posisi. */
export function formatSize(size: number, szDecimals: number): string {
  if (!(size > 0) || !Number.isFinite(size)) throw new Error("size harus > 0");
  const f = 10 ** szDecimals;
  const floored = Math.floor(size * f + 1e-9) / f;
  if (floored <= 0) throw new Error("size menjadi 0 setelah pembulatan ke szDecimals");
  return stripZeros(floored.toFixed(szDecimals));
}

export function formatPrice(px: number, szDecimals: number, market: MarketType): string {
  if (!(px > 0) || !Number.isFinite(px)) throw new Error("harga harus > 0");
  const maxDec = MAX_DECIMALS[market] - szDecimals;
  if (maxDec < 0) throw new Error("szDecimals melebihi MAX_DECIMALS");
  if (px >= 100000) return String(Math.round(px)); // bilangan bulat selalu valid
  const rounded5 = Number(px.toPrecision(5));
  const out = stripZeros(rounded5.toFixed(maxDec));
  if (!(Number(out) > 0)) throw new Error("harga menjadi 0 di bawah aturan tick");
  return out;
}

export function sigFigs(s: string): number {
  const digits = s.replace("-", "").replace(".", "").replace(/^0+/, "");
  return digits.length;
}

/** Validasi harga string terhadap aturan tick (dipakai sebagai assertion sebelum kirim order). */
export function isValidPrice(s: string, szDecimals: number, market: MarketType): boolean {
  if (!/^\d+(\.\d+)?$/.test(s)) return false;
  if (!(Number(s) > 0)) return false;
  if (/\.\d*0$/.test(s)) return false; // trailing zero tidak diperbolehkan
  const dec = s.includes(".") ? s.split(".")[1].length : 0;
  if (dec > MAX_DECIMALS[market] - szDecimals) return false;
  if (!s.includes(".")) return true; // integer selalu valid
  return sigFigs(s) <= 5;
}

export function slippagePrice(isBuy: boolean, ref: number, slipPct: number): number {
  return isBuy ? ref * (1 + slipPct / 100) : ref * (1 - slipPct / 100);
}

/** Pastikan harga hasil pembulatan tick tidak menyimpang jauh dari referensi (mis. token mikro-harga). */
export function priceWithinBand(formatted: string, ref: number, tolPct: number): boolean {
  const p = Number(formatted);
  return Math.abs(p - ref) / ref * 100 <= tolPct;
}

import { memo } from "../memo";
import { infoCall } from "./client";
import type { Candle, HlEnv } from "../types";

const num = (v: unknown): number => (v === null || v === undefined ? NaN : Number(v));

// ---------- PERP ----------
export interface PerpSnapshot {
  name: string;
  assetId: number; // indeks di universe (docs: asset-ids)
  szDecimals: number;
  maxLeverage: number;
  isolatedOnly: boolean;
  isDelisted: boolean;
  markPx: number;
  midPx: number | null;
  oraclePx: number;
  fundingPerHour: number; // docs funding: funding dibayar tiap jam
  openInterest: number; // satuan koin dasar
  oiUsd: number; // openInterest * markPx
  dayNtlVlm: number;
  prevDayPx: number;
  change24hPct: number;
}

export async function getPerpSnapshots(env: HlEnv, fresh = false): Promise<PerpSnapshot[]> {
  return memo(`perp:${env}`, 20_000, async () => {
    const res: any = await infoCall(env, "metaAndAssetCtxs", (c) => (c as any).metaAndAssetCtxs());
    const [meta, ctxs] = res;
    if (!meta?.universe || !Array.isArray(ctxs) || meta.universe.length !== ctxs.length) {
      throw new Error("metaAndAssetCtxs: panjang universe dan ctx tidak sama (asumsi alignment tidak valid)");
    }
    return meta.universe.map((u: any, i: number): PerpSnapshot => {
      const c = ctxs[i];
      const markPx = num(c.markPx);
      const prev = num(c.prevDayPx);
      const oi = num(c.openInterest);
      return {
        name: u.name,
        assetId: i,
        szDecimals: u.szDecimals,
        maxLeverage: u.maxLeverage,
        isolatedOnly: u.onlyIsolated === true || typeof u.marginMode === "string",
        isDelisted: u.isDelisted === true,
        markPx,
        midPx: c.midPx === null || c.midPx === undefined ? null : num(c.midPx),
        oraclePx: num(c.oraclePx),
        fundingPerHour: num(c.funding),
        openInterest: oi,
        oiUsd: oi * markPx,
        dayNtlVlm: num(c.dayNtlVlm),
        prevDayPx: prev,
        change24hPct: prev > 0 ? ((markPx - prev) / prev) * 100 : 0,
      };
    });
  }, fresh);
}

// ---------- SPOT ----------
export interface SpotSnapshot {
  name: string; // dipakai sebagai "coin" untuk l2Book/candle: "PURR/USDC" atau "@<index>"
  assetId: number; // 10000 + index (docs: asset-ids)
  index: number;
  baseName: string;
  szDecimals: number; // szDecimals token dasar
  isCanonical: boolean;
  markPx: number;
  midPx: number | null;
  prevDayPx: number;
  dayNtlVlm: number;
  change24hPct: number;
}

export async function getSpotSnapshots(env: HlEnv, fresh = false): Promise<SpotSnapshot[]> {
  return memo(`spot:${env}`, 20_000, async () => {
    const res: any = await infoCall(env, "spotMetaAndAssetCtxs", (c) => (c as any).spotMetaAndAssetCtxs());
    const [meta, ctxs] = res;
    if (!meta?.universe || !Array.isArray(ctxs) || meta.universe.length !== ctxs.length) {
      throw new Error("spotMetaAndAssetCtxs: panjang universe dan ctx tidak sama (asumsi alignment tidak valid)");
    }
    const out: SpotSnapshot[] = [];
    meta.universe.forEach((u: any, i: number) => {
      const [baseIdx, quoteIdx] = u.tokens;
      if (quoteIdx !== 0) return; // hanya pair berkuotasi USDC (token index 0)
      const base = meta.tokens.find((t: any) => t.index === baseIdx);
      if (!base) return;
      const c = ctxs[i];
      const markPx = num(c.markPx);
      const prev = num(c.prevDayPx);
      out.push({
        name: u.name,
        assetId: 10000 + u.index,
        index: u.index,
        baseName: base.name,
        szDecimals: base.szDecimals,
        isCanonical: u.isCanonical === true,
        markPx,
        midPx: c.midPx === null || c.midPx === undefined ? null : num(c.midPx),
        prevDayPx: prev,
        dayNtlVlm: num(c.dayNtlVlm),
        change24hPct: prev > 0 ? ((markPx - prev) / prev) * 100 : 0,
      });
    });
    return out;
  }, fresh);
}

// ---------- umum ----------
export async function getMids(env: HlEnv): Promise<Record<string, number>> {
  return memo(`mids:${env}`, 5_000, async () => {
    const raw: any = await infoCall(env, "allMids", (c) => (c as any).allMids());
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = Number(v);
    return out;
  });
}

export interface BookSummary {
  bestBid: number;
  bestAsk: number;
  mid: number;
  spreadPct: number;
  bidDepthUsd1Pct: number;
  askDepthUsd1Pct: number;
}

/** levels[0] = bids, levels[1] = asks (contoh respons l2Book di docs). */
export async function getBook(env: HlEnv, coin: string): Promise<BookSummary | null> {
  const raw: any = await infoCall(env, "l2Book", (c) => (c as any).l2Book({ coin }));
  const bids = raw?.levels?.[0] ?? [];
  const asks = raw?.levels?.[1] ?? [];
  if (!bids.length || !asks.length) return null;
  const bestBid = Number(bids[0].px);
  const bestAsk = Number(asks[0].px);
  const mid = (bestBid + bestAsk) / 2;
  const depth = (lv: any[], ok: (p: number) => boolean) =>
    lv.reduce((a, l) => (ok(Number(l.px)) ? a + Number(l.px) * Number(l.sz) : a), 0);
  return {
    bestBid,
    bestAsk,
    mid,
    spreadPct: ((bestAsk - bestBid) / mid) * 100,
    bidDepthUsd1Pct: depth(bids, (p) => p >= mid * 0.99),
    askDepthUsd1Pct: depth(asks, (p) => p <= mid * 1.01),
  };
}

const INTERVAL_MS: Record<string, number> = {
  "1m": 60e3, "3m": 180e3, "5m": 300e3, "15m": 900e3, "30m": 1800e3, "1h": 3600e3,
  "2h": 7200e3, "4h": 14400e3, "8h": 28800e3, "12h": 43200e3, "1d": 86400e3,
};
export const INTERVALS = Object.keys(INTERVAL_MS);

/** candleSnapshot (docs: maksimum 5000 candle terbaru). Field respons: t,o,h,l,c,v sebagai string. */
export async function getCandles(env: HlEnv, coin: string, interval: string, count = 100): Promise<Candle[]> {
  const ms = INTERVAL_MS[interval];
  if (!ms) throw new Error(`interval tidak didukung: ${interval}`);
  const n = Math.min(count, 500);
  const startTime = Date.now() - n * ms;
  const raw: any[] = await infoCall(env, "candleSnapshot", (c) => (c as any).candleSnapshot({ coin, interval, startTime }));
  return raw.map((r) => ({ t: r.t, o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: Number(r.v) }));
}

export async function getFundingHistory(env: HlEnv, coin: string, hours: number): Promise<{ time: number; rate: number }[]> {
  const startTime = Date.now() - hours * 3600_000;
  const raw: any[] = await infoCall(env, "fundingHistory", (c) => (c as any).fundingHistory({ coin, startTime }));
  return raw.map((r) => ({ time: r.time, rate: Number(r.fundingRate) }));
}

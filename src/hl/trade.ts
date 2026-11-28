import { charge, exchangeClient } from "./client";
import { formatPrice, formatSize, isValidPrice, priceWithinBand, slippagePrice } from "./format";
import type { HlEnv, MarketType } from "../types";

export class HlOrderError extends Error {}

export interface FillResult {
  totalSz: number;
  avgPx: number;
  oid: string;
}

function firstStatus(res: any): any {
  const st = res?.response?.data?.statuses?.[0];
  if (!st) throw new HlOrderError(`respons order tidak dikenal: ${JSON.stringify(res)}`);
  if (typeof st === "object" && "error" in st) throw new HlOrderError(String(st.error));
  return st;
}

export interface IocParams {
  env: HlEnv;
  agentKey: string;
  market: MarketType;
  assetId: number;
  szDecimals: number;
  isBuy: boolean;
  size: number;
  refPx: number;
  slippagePct: number;
  reduceOnly: boolean;
}

/**
 * Hyperliquid tidak punya order "market" murni di API; order setara-market dibuat sebagai limit IOC
 * dengan harga agresif (refPx +/- slippage). TIF Ioc: sisa yang tidak terisi dibatalkan (docs exchange-endpoint).
 */
export async function placeIoc(p: IocParams): Promise<FillResult> {
  const px = formatPrice(slippagePrice(p.isBuy, p.refPx, p.slippagePct), p.szDecimals, p.market);
  if (!isValidPrice(px, p.szDecimals, p.market)) throw new HlOrderError(`harga tidak lolos aturan tick: ${px}`);
  if (!priceWithinBand(px, p.refPx, p.slippagePct * 2 + 0.1)) throw new HlOrderError(`pembulatan tick terlalu kasar untuk harga ${p.refPx}`);
  const sz = formatSize(p.size, p.szDecimals);
  await charge(1);
  const res = await exchangeClient(p.env, p.agentKey).order({
    orders: [{ a: p.assetId, b: p.isBuy, p: px, s: sz, r: p.reduceOnly, t: { limit: { tif: "Ioc" } } }],
    grouping: "na",
  } as any);
  const st = firstStatus(res);
  if (st.filled) return { totalSz: Number(st.filled.totalSz), avgPx: Number(st.filled.avgPx), oid: String(st.filled.oid) };
  throw new HlOrderError(`order IOC tidak terisi: ${JSON.stringify(st)}`);
}

/** Stop loss trigger (market) reduce-only. Harga limit diisi sama dengan triggerPx (pola contoh SDK resmi). */
export async function placeStopLoss(p: {
  env: HlEnv; agentKey: string; assetId: number; szDecimals: number; closeIsBuy: boolean; size: number; triggerPx: number;
}): Promise<string> {
  const px = formatPrice(p.triggerPx, p.szDecimals, "PERP");
  const sz = formatSize(p.size, p.szDecimals);
  await charge(1);
  const res = await exchangeClient(p.env, p.agentKey).order({
    orders: [{ a: p.assetId, b: p.closeIsBuy, p: px, s: sz, r: true, t: { trigger: { isMarket: true, triggerPx: px, tpsl: "sl" } } }],
    grouping: "na",
  } as any);
  const st = firstStatus(res);
  if (st.resting) return String(st.resting.oid);
  throw new HlOrderError(`SL tidak resting: ${JSON.stringify(st)}`);
}

export async function cancelOrder(env: HlEnv, agentKey: string, assetId: number, oid: string): Promise<void> {
  await charge(1);
  await exchangeClient(env, agentKey).cancel({ cancels: [{ a: assetId, o: Number(oid) }] } as any);
}

export async function setLeverage(env: HlEnv, agentKey: string, assetId: number, isCross: boolean, leverage: number): Promise<void> {
  await charge(1);
  await exchangeClient(env, agentKey).updateLeverage({ asset: assetId, isCross, leverage } as any);
}

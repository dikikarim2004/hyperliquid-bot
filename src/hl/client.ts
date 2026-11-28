// Adapter tunggal ke SDK @nktkas/hyperliquid (v0.33.3). Semua pemanggilan SDK lewat file ini
// supaya jika nama method/parameter SDK berubah, cukup memperbaiki di sini (cek dengan: npm run smoke:hl).
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import type { HlEnv } from "../types";

type Limiter = (weight: number) => Promise<void>;
let limiter: Limiter = async () => {};
export function setRateLimiter(fn: Limiter): void {
  limiter = fn;
}
export const charge = (w: number) => limiter(w);

// Bobot sesuai docs (rate-limits-and-user-limits): info ringan = 2, userRole = 60, lainnya = 20.
const W2 = new Set(["allMids", "l2Book", "clearinghouseState", "orderStatus", "spotClearinghouseState", "exchangeStatus"]);
export function infoWeight(type: string): number {
  if (type === "userRole") return 60;
  return W2.has(type) ? 2 : 20;
}
// Bobot tambahan per 20 item respons (candleSnapshot: per 60 item).
const PER20 = new Set(["userFills", "userFillsByTime", "fundingHistory", "userFunding", "historicalOrders", "recentTrades"]);
export function extraWeight(type: string, items: number): number {
  if (type === "candleSnapshot") return Math.floor(items / 60);
  return PER20.has(type) ? Math.floor(items / 20) : 0;
}

const infos = new Map<HlEnv, InfoClient>();
export function infoClient(env: HlEnv): InfoClient {
  let c = infos.get(env);
  if (!c) {
    c = new InfoClient({ transport: new HttpTransport({ isTestnet: env === "TESTNET" }) });
    infos.set(env, c);
  }
  return c;
}

export function exchangeClient(env: HlEnv, agentPrivateKey: string): ExchangeClient {
  const wallet = privateKeyToAccount(agentPrivateKey as `0x${string}`);
  return new ExchangeClient({ transport: new HttpTransport({ isTestnet: env === "TESTNET" }), wallet });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Panggilan baca (info) dengan rate limit bobot + retry ringan. Aksi tulis TIDAK di-retry otomatis. */
export async function infoCall<T>(env: HlEnv, type: string, fn: (c: InfoClient) => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    await limiter(infoWeight(type));
    try {
      const res = await fn(infoClient(env));
      if (Array.isArray(res)) {
        const extra = extraWeight(type, res.length);
        if (extra > 0) await limiter(extra);
      }
      return res;
    } catch (e) {
      lastErr = e;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

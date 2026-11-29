// Rate limit jendela tetap per kunci. Penyimpanan diinjeksi supaya logikanya bisa diuji tanpa Redis.
import type { Redis } from "ioredis";

export interface CounterStore {
  /** Naikkan counter lalu kembalikan nilainya; set kedaluwarsa pada kenaikan pertama. */
  incr(key: string, ttlSec: number): Promise<number>;
}

export async function allow(store: CounterStore, key: string, limit: number, windowSec: number, nowMs = Date.now()): Promise<boolean> {
  const bucket = Math.floor(nowMs / (windowSec * 1000));
  const n = await store.incr(`${key}:${bucket}`, windowSec * 2);
  return n <= limit;
}

export const redisCounter = (redis: Redis): CounterStore => ({
  async incr(key, ttlSec) {
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, ttlSec);
    return n;
  },
});

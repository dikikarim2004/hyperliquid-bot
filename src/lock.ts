import { randomUUID } from "node:crypto";
import { getRedis } from "./redis";

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/** Lock per akun agar siklus (screening/management/monitor/aksi) untuk satu akun tidak saling tumpang tindih. */
export async function withAccountLock<T>(accountId: string, ttlMs: number, fn: () => Promise<T>): Promise<{ ran: boolean; value?: T }> {
  const redis = getRedis();
  const key = `lock:account:${accountId}`;
  const token = randomUUID();
  const ok = await redis.set(key, token, "PX", ttlMs, "NX");
  if (ok !== "OK") return { ran: false };
  try {
    return { ran: true, value: await fn() };
  } finally {
    await redis.eval(RELEASE, 1, key, token);
  }
}

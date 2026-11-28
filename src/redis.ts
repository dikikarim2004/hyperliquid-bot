import { Redis } from "ioredis";
import { getEnv } from "./env";

let conn: Redis | null = null;

// maxRetriesPerRequest: null wajib untuk koneksi yang dipakai BullMQ Worker (docs BullMQ).
export function getRedis(): Redis {
  if (!conn) conn = new Redis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
  return conn;
}

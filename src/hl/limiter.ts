// Rate limit Hyperliquid per IP (docs: rate-limits-and-user-limits): bobot REST agregat 1200 per menit.
// Semua user di server ini berbagi satu IP, jadi bobot dihitung global lewat Redis (jendela per menit).
import { getRedis } from "../redis";
import { getEnv } from "../env";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function takeWeight(weight: number): Promise<void> {
  const budget = getEnv().HL_IP_WEIGHT_BUDGET;
  if (weight > budget) throw new Error(`bobot ${weight} melebihi budget ${budget}`);
  const redis = getRedis();
  for (;;) {
    const minute = Math.floor(Date.now() / 60000);
    const key = `hl:weight:${minute}`;
    const used = await redis.incrby(key, weight);
    if (used === weight) await redis.expire(key, 120);
    if (used <= budget) return;
    await redis.decrby(key, weight); // kembalikan, tunggu menit berikutnya
    await sleep(60000 - (Date.now() % 60000) + 50);
  }
}

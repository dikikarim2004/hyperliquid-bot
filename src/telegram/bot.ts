// Proses bot Telegram (long polling). JALANKAN HANYA SATU INSTANS: dua proses getUpdates pada token yang sama
// saling bentrok. Update diproses at-most-once: offset disimpan ke Redis SEBELUM perintah dijalankan, supaya
// restart tidak mengulang aksi trading (mis. /close) yang sudah dieksekusi.
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { setRateLimiter } from "../hl/client";
import { takeWeight } from "../hl/limiter";
import { errMsg, log } from "../logger";
import { deleteWebhook, getMe, getUpdates } from "./api";
import { processUpdate } from "./dispatch";

const OFFSET_KEY = "tg:offset";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const env = getEnv();
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN wajib diisi untuk menjalankan bot");
  setRateLimiter(takeWeight);
  const me = await getMe();
  await deleteWebhook(); // long polling tidak bisa berjalan selagi webhook aktif
  const redis = getRedis();
  let offset = Number((await redis.get(OFFSET_KEY)) ?? 0);
  log.info("bot Telegram berjalan", { username: me.username, admins: env.TELEGRAM_ADMIN_IDS.length, offset });

  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));

  for (;;) {
    try {
      const updates = await getUpdates(offset || undefined, 25);
      for (const u of updates) {
        offset = u.update_id + 1;
        await redis.set(OFFSET_KEY, String(offset)); // at-most-once: simpan sebelum diproses
        void processUpdate(u, me.username); // dikerjakan di antrian per-user; polling tidak menunggu
      }
    } catch (e) {
      log.warn("polling gagal, coba lagi", { error: errMsg(e) });
      await sleep(3000);
    }
  }
}

main().catch((e) => { log.error("fatal", { error: errMsg(e) }); process.exit(1); });

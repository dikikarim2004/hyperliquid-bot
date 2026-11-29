// Proses bot Telegram (long polling). JALANKAN HANYA SATU INSTANS: dua proses getUpdates pada token yang sama
// saling bentrok. Update diproses at-most-once: offset disimpan ke Redis SEBELUM perintah dijalankan, supaya
// restart tidak mengulang aksi trading (mis. /close) yang sudah dieksekusi.
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { setRateLimiter } from "../hl/client";
import { takeWeight } from "../hl/limiter";
import { errMsg, log } from "../logger";
import { deleteMessage, deleteWebhook, getMe, getUpdates, sendMessage, type TgUpdate } from "./api";
import { handleMessage } from "./handlers";
import { looksLikePrivateKey } from "./parse";
import { allow, redisCounter } from "./ratelimit";

const OFFSET_KEY = "tg:offset";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Per-user berurutan (tidak ada dua perintah user yang sama berjalan bersamaan), antar-user paralel.
const tails = new Map<string, Promise<void>>();
function enqueue(userId: string, fn: () => Promise<void>): void {
  const prev = tails.get(userId) ?? Promise.resolve();
  const next = prev.then(fn).catch((e) => log.error("handler gagal", { userId, error: errMsg(e) }));
  tails.set(userId, next);
  void next.then(() => { if (tails.get(userId) === next) tails.delete(userId); });
}

async function processUpdate(u: TgUpdate, botUsername: string | undefined): Promise<void> {
  const msg = u.message;
  if (!msg?.text || !msg.from || msg.from.is_bot) return;
  if (msg.chat.type !== "private") return; // hanya chat pribadi: tidak ada kontrol akun dari grup
  const userId = String(msg.from.id);
  const chatId = String(msg.chat.id);

  enqueue(userId, async () => {
    try {
      if (!(await allow(redisCounter(getRedis()), `tg:rl:${userId}`, 30, 60))) {
        await sendMessage(chatId, "Terlalu banyak pesan. Tunggu sebentar.");
        return;
      }
      // Private key tidak boleh lewat chat. Hapus pesannya (best-effort) dan peringatkan; JANGAN diproses/di-log.
      if (looksLikePrivateKey(msg.text!)) {
        await deleteMessage(chatId, msg.message_id);
        await sendMessage(chatId, "Pesan Anda tampak berisi private key. Jangan pernah mengirim private key ke bot ini. Saya berusaha menghapusnya; bila itu kunci sungguhan, anggap SUDAH BOCOR dan pindahkan dana / ganti kunci.");
        return;
      }
      const reply = await handleMessage({ userId, chatId, username: msg.from!.username, text: msg.text!, botUsername });
      await sendMessage(chatId, reply);
    } catch (e) {
      log.error("perintah gagal", { userId, error: errMsg(e) });
      await sendMessage(chatId, "Terjadi kesalahan saat memproses perintah. Coba lagi; jika berulang, hubungi admin.").catch(() => {});
    }
  });
}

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
        await processUpdate(u, me.username);
      }
    } catch (e) {
      log.warn("polling gagal, coba lagi", { error: errMsg(e) });
      await sleep(3000);
    }
  }
}

main().catch((e) => { log.error("fatal", { error: errMsg(e) }); process.exit(1); });

// Routing satu update Telegram -> aksi. Dipisah dari bot.ts (polling) agar bisa diuji tanpa jaringan.
// Urutan di jalur pesan: rate limit -> (jika user sedang import) HAPUS pesan lebih dulu lalu proses sebagai kunci
// -> deteksi kunci di luar alur import (hapus + peringatan) -> perintah biasa.
import { db } from "../db";
import { getRedis } from "../redis";
import { errMsg, log } from "../logger";
import { redactSecrets } from "../rules/wallets";
import { answerCallbackQuery, deleteMessage, sendMessage, type TgCallbackQuery, type TgMessage, type TgUpdate } from "./api";
import { handleMessage } from "./handlers";
import { looksLikePrivateKey } from "./parse";
import { takePendingImport } from "./pending";
import { allow, redisCounter } from "./ratelimit";
import type { Incoming, Reply } from "./types";
import { handleCallback, handleKeyImport } from "./wallets";

// Per-user berurutan (tidak ada dua perintah user yang sama berjalan bersamaan), antar-user paralel.
const tails = new Map<string, Promise<void>>();
function enqueue(userId: string, fn: () => Promise<void>): Promise<void> {
  const prev = tails.get(userId) ?? Promise.resolve();
  const next = prev.then(fn).catch((e) => log.error("handler gagal", { userId, error: redactSecrets(errMsg(e)) }));
  tails.set(userId, next);
  void next.then(() => { if (tails.get(userId) === next) tails.delete(userId); });
  return next;
}

const send = (chatId: string, r: Reply) => sendMessage(chatId, r.text, r.keyboard);
const GENERIC_ERROR = "Terjadi kesalahan saat memproses permintaan. Coba lagi; jika berulang, hubungi admin.";
const DELETE_FAILED = "\n\nPERHATIAN: saya gagal menghapus pesan yang berisi kunci Anda. Hapus manual sekarang.";

/** Mengembalikan promise yang selesai saat pekerjaan update ini selesai (bot tidak perlu menunggunya). */
export function processUpdate(u: TgUpdate, botUsername: string | undefined): Promise<void> {
  if (u.callback_query) return processCallback(u.callback_query);
  const msg = u.message;
  if (!msg?.text || !msg.from || msg.from.is_bot) return Promise.resolve();
  if (msg.chat.type !== "private") return Promise.resolve(); // hanya chat pribadi: tidak ada kontrol dari grup
  return processMessage(msg as TgMessage & { text: string; from: NonNullable<TgMessage["from"]> }, botUsername);
}

function processMessage(msg: TgMessage & { text: string; from: NonNullable<TgMessage["from"]> }, botUsername: string | undefined): Promise<void> {
  const userId = String(msg.from.id);
  const chatId = String(msg.chat.id);
  const text = msg.text;
  const inc: Incoming = { userId, chatId, username: msg.from.username, text, botUsername };

  return enqueue(userId, async () => {
    try {
      if (!(await allow(redisCounter(getRedis()), `tg:rl:${userId}`, 30, 60))) {
        await sendMessage(chatId, "Terlalu banyak pesan. Tunggu sebentar.");
        return;
      }

      // Pesan non-perintah saat user sedang "/wallets import" = kunci. Hapus DULU, baru proses; jangan di-log.
      if (!text.trim().startsWith("/")) {
        const pending = await takePendingImport(userId);
        if (pending) {
          const deleted = await deleteMessage(chatId, msg.message_id);
          const user: any = await db().user.findUnique({ where: { telegramUserId: userId } });
          if (!user) { await sendMessage(chatId, "Kirim /start dulu."); return; }
          const reply = await handleKeyImport(user, inc, pending, text);
          await send(chatId, deleted ? reply : { ...reply, text: reply.text + DELETE_FAILED });
          return;
        }
      }

      // Kunci yang dikirim di luar alur import: jangan diproses, hapus, dan peringatkan.
      if (looksLikePrivateKey(text)) {
        const deleted = await deleteMessage(chatId, msg.message_id);
        await sendMessage(chatId, "Pesan Anda tampak berisi private key. Untuk mengimpor wallet gunakan /wallets import dulu, baru kirim kuncinya. Bila itu kunci sungguhan dan sudah terkirim di luar alur ini, anggap SUDAH BOCOR." + (deleted ? "" : DELETE_FAILED));
        return;
      }

      await send(chatId, await handleMessage(inc));
    } catch (e) {
      log.error("perintah gagal", { userId, error: redactSecrets(errMsg(e)) });
      await sendMessage(chatId, GENERIC_ERROR).catch(() => {});
    }
  });
}

function processCallback(cq: TgCallbackQuery): Promise<void> {
  const answer = () => answerCallbackQuery(cq.id).catch(() => {}); // jawab segera agar loading di tombol berhenti
  const chat = cq.message?.chat;
  // Identitas = cq.from. Hanya chat pribadi milik user itu sendiri.
  if (!chat || chat.type !== "private" || !cq.data || cq.from.is_bot || chat.id !== cq.from.id) return answer().then(() => {});
  const userId = String(cq.from.id);
  const chatId = String(chat.id);
  const inc: Incoming = { userId, chatId, username: cq.from.username, text: cq.data };

  return answer().then(() => enqueue(userId, async () => {
    try {
      if (!(await allow(redisCounter(getRedis()), `tg:rl:${userId}`, 30, 60))) return;
      const user: any = await db().user.findUnique({ where: { telegramUserId: userId } });
      if (!user) { await sendMessage(chatId, "Kirim /start dulu."); return; }
      await send(chatId, await handleCallback(user, inc, cq.data!));
    } catch (e) {
      log.error("callback gagal", { userId, error: redactSecrets(errMsg(e)) });
      await sendMessage(chatId, GENERIC_ERROR).catch(() => {});
    }
  }));
}

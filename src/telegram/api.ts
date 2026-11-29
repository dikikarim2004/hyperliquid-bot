// Klien tipis Telegram Bot API (HTTPS POST JSON ke https://api.telegram.org/bot<token>/<method>).
// Tanpa dependensi tambahan. Fakta yang dipakai (docs Telegram): long polling lewat getUpdates dengan
// offset = update_id terakhir + 1; long polling tidak bisa dipakai selagi webhook aktif; batas teks 4096.
import { getEnv } from "../env";
import { chunkText } from "./parse";
import { log } from "../logger";

export interface TgUser { id: number; username?: string; is_bot?: boolean }
export interface TgMessage { message_id: number; from?: TgUser; chat: { id: number; type: string }; text?: string }
export interface TgCallbackQuery { id: string; from: TgUser; message?: TgMessage; data?: string }
export interface TgUpdate { update_id: number; message?: TgMessage; callback_query?: TgCallbackQuery }
export interface InlineButton { text: string; callback_data: string } // callback_data: 1-64 byte
export type Keyboard = InlineButton[][];

export class TelegramError extends Error {
  constructor(message: string, public code?: number, public retryAfter?: number) { super(message); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  const token = getEnv().TELEGRAM_BOT_TOKEN;
  if (!token) throw new TelegramError("TELEGRAM_BOT_TOKEN belum diisi");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json: any = await res.json().catch(() => null);
  if (!json?.ok) {
    // Pesan error sengaja tidak memuat URL (agar token tidak bocor ke log).
    throw new TelegramError(`telegram ${method}: ${json?.description ?? `HTTP ${res.status}`}`, json?.error_code ?? res.status, json?.parameters?.retry_after);
  }
  return json.result as T;
}

export const getMe = () => call<TgUser>("getMe", {});
export const deleteWebhook = () => call<boolean>("deleteWebhook", {});

export const getUpdates = (offset: number | undefined, timeoutSec = 25) =>
  call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, (timeoutSec + 15) * 1000);

/** Kirim teks polos (tanpa parse_mode, supaya isi dinamis tidak perlu di-escape). Potong bila > batas. */
export async function sendMessage(chatId: string | number, text: string, keyboard?: Keyboard): Promise<void> {
  const parts = chunkText(text || "(kosong)");
  for (let i = 0; i < parts.length; i++) {
    const body: Record<string, unknown> = { chat_id: chatId, text: parts[i] };
    if (keyboard && i === parts.length - 1) body.reply_markup = { inline_keyboard: keyboard }; // tombol di potongan terakhir
    try {
      await call("sendMessage", body);
    } catch (e) {
      if (e instanceof TelegramError && e.code === 429 && e.retryAfter) {
        await sleep((e.retryAfter + 1) * 1000);
        await call("sendMessage", body);
      } else {
        throw e;
      }
    }
  }
}

/** Wajib dijawab untuk setiap callback query agar indikator loading di tombol berhenti. */
export const answerCallbackQuery = (callbackQueryId: string) => call<boolean>("answerCallbackQuery", { callback_query_id: callbackQueryId });

/** Best-effort: bot mungkin tidak berhak menghapus pesan; kegagalan tidak boleh menghentikan alur. */
export async function deleteMessage(chatId: string | number, messageId: number): Promise<boolean> {
  try {
    return await call<boolean>("deleteMessage", { chat_id: chatId, message_id: messageId });
  } catch (e) {
    log.warn("deleteMessage gagal", { error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

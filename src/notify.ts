import { getEnv } from "./env";
import { log, errMsg } from "./logger";

/** Notifikasi Telegram per user (hanya kirim pesan; tidak ada penerimaan perintah). */
export async function notify(chatId: string | null | undefined, text: string): Promise<void> {
  const token = getEnv().TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000) }),
    });
    if (!res.ok) log.warn("telegram gagal", { status: res.status });
  } catch (e) {
    log.warn("telegram error", { error: errMsg(e) });
  }
}

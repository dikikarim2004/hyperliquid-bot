// Tampilan menu wallet (murni, tanpa I/O) agar bisa diuji.
import type { HlEnv } from "../types";
import { MAX_WALLETS_PER_USER, shortAddr } from "../rules/wallets";
import type { Keyboard } from "./api";

export interface WalletView {
  id: string; env: HlEnv; label?: string | null; masterAddress: string;
  agentVerified: boolean; active: boolean; modeText: string;
}

/** Penanda singkat wallet yang dipakai di balasan: "#2 MAINNET 0xabcd…1234". */
export const walletTag = (n: number, w: { env: HlEnv; masterAddress: string }): string => `#${n} ${w.env} ${shortAddr(w.masterAddress)}`;

export function walletMenuText(ws: WalletView[], activeId: string | null | undefined): string {
  const head = `Wallets Anda (${ws.length}/${MAX_WALLETS_PER_USER})`;
  const body = ws.length
    ? ws.map((w, i) =>
        `${walletTag(i + 1, w)}${w.id === activeId ? "  [AKTIF]" : ""}${w.label ? `  "${w.label}"` : ""}\n    API wallet: ${w.agentVerified ? "terverifikasi" : "BELUM terverifikasi"} | auto-trading: ${w.active ? "berjalan" : "jeda"} | mode: ${w.modeText}`,
      ).join("\n")
    : "(belum ada wallet)";
  return [
    head, "", body, "",
    "Wallet aktif = default untuk semua perintah (/status, /set, /mode, ...). Trading otomatis tetap diatur per wallet lewat /activate dan /pause; tulis #nomor untuk menargetkan wallet lain, mis. /status #2.",
    "",
    "/wallets import <testnet|mainnet> [label]   import dengan private key",
    "/wallets use #nomor      jadikan wallet aktif",
    "/wallets remove #nomor   hapus wallet",
    "/new <env> <alamat>      buat wallet tanpa private key (disetujui manual)",
  ].join("\n");
}

/** callback_data Telegram dibatasi 1-64 byte; id cuid (25 karakter) + prefix 3 karakter aman. */
export function walletKeyboard(ws: { id: string; env: HlEnv; masterAddress: string }[], activeId: string | null | undefined): Keyboard {
  const rows: Keyboard = ws
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => w.id !== activeId)
    .map(({ w, i }) => [{ text: `Pilih ${walletTag(i + 1, w)}`, callback_data: `wu:${w.id}` }]);
  rows.push([
    { text: "+ Import TESTNET", callback_data: "wi:t" },
    { text: "+ Import MAINNET", callback_data: "wi:m" },
  ]);
  return rows;
}

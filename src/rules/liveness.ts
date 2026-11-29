// Aturan murni (tanpa I/O) tentang kapan sebuah akun boleh/benar-benar trading live.
// Satu sumber kebenaran untuk REST API, bot Telegram, dan loadCtx supaya pengaman tidak terduplikasi.
import type { HlEnv } from "../types";

export interface LiveInput {
  dryRun: boolean;
  agentVerified: boolean;
  env: HlEnv;
  allowMainnetLive: boolean; // flag global server (ALLOW_MAINNET_LIVE)
  userMainnetAllowed: boolean; // allowlist per user (User.mainnetAllowed)
}

/** Apakah siklus akun ini mengirim order BARU ke exchange. Semua syarat harus terpenuhi. */
export function computeLive(i: LiveInput): boolean {
  if (i.dryRun || !i.agentVerified) return false;
  if (i.env === "TESTNET") return true;
  return i.allowMainnetLive && i.userMainnetAllowed;
}

export interface Blocker {
  status: number;
  error: string;
}

/** Alasan mengapa akun TIDAK boleh dipindah ke mode live; null bila boleh. */
export function liveBlocker(i: Omit<LiveInput, "dryRun">): Blocker | null {
  if (!i.agentVerified) return { status: 409, error: "API wallet belum terverifikasi" };
  if (i.env === "MAINNET") {
    if (!i.allowMainnetLive) return { status: 403, error: "trading live MAINNET dimatikan di server (ALLOW_MAINNET_LIVE=false)" };
    if (!i.userMainnetAllowed) return { status: 403, error: "akun Anda belum masuk allowlist MAINNET; minta admin menyetujui" };
  }
  return null;
}

/**
 * Posisi nyata (simulated=false) HARUS selalu dikelola lewat exchange, apa pun mode akun saat ini.
 * Tanpa aturan ini, mengubah dryRun/verifikasi/flag saat posisi live terbuka akan membuat posisi
 * nyata "ditutup" hanya di database tanpa order tutup ke exchange.
 */
export function isRealPosition(p: { simulated: boolean }): boolean {
  return !p.simulated;
}

/** Batas notional efektif per posisi: MAINNET dibatasi tambahan oleh MAINNET_NOTIONAL_CAP_USD (0 = nonaktif). */
export function effectiveNotionalCap(env: HlEnv, cfgCapUsd: number, mainnetCapUsd: number): number {
  if (env === "MAINNET" && mainnetCapUsd > 0) return Math.min(cfgCapUsd, mainnetCapUsd);
  return cfgCapUsd;
}

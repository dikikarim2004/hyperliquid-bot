// Fungsi murni untuk bot Telegram (tanpa I/O) agar bisa diuji unit.
import type { HlEnv } from "../types";

export const TG_MAX_CHARS = 4096; // batas teks sendMessage di Bot API
const SAFE_CHUNK = 4000;

/** "/cmd@NamaBot a b" -> {cmd:"cmd", args:["a","b"]}. Null bila bukan perintah atau ditujukan ke bot lain. */
export function parseCommand(text: string, botUsername?: string): { cmd: string; args: string[] } | null {
  const t = text.trim();
  if (!t.startsWith("/")) return null;
  const [head, ...args] = t.split(/\s+/);
  const [name, target] = head.slice(1).split("@");
  if (!/^[A-Za-z0-9_]{1,32}$/.test(name)) return null;
  if (target && botUsername && target.toLowerCase() !== botUsername.toLowerCase()) return null;
  return { cmd: name.toLowerCase(), args };
}

export function parseEnvName(s: string | undefined): HlEnv | null {
  const v = (s ?? "").toLowerCase();
  return v === "testnet" ? "TESTNET" : v === "mainnet" ? "MAINNET" : null;
}

export interface EnvSplit { env?: HlEnv; rest: string[]; error?: string }

/**
 * Argumen pertama boleh nama env. Bila tidak diberikan dan user hanya punya SATU akun, akun itu dipakai.
 * Tidak pernah menebak env bila user punya dua akun (menghindari aksi di akun yang salah, terutama mainnet).
 */
export function splitEnvArg(args: string[], accountEnvs: HlEnv[]): EnvSplit {
  const first = parseEnvName(args[0]);
  if (first) return { env: first, rest: args.slice(1) };
  if (accountEnvs.length === 1) return { env: accountEnvs[0], rest: args };
  if (accountEnvs.length === 0) return { rest: args, error: "Anda belum punya akun. Buat dengan: /new testnet 0xALAMAT_HYPERLIQUID_ANDA" };
  return { rest: args, error: "Anda punya akun TESTNET dan MAINNET. Sebutkan env: testnet atau mainnet." };
}

/** Cocokkan awalan id (min 6 karakter) ke tepat satu id. */
export function matchPrefix(ids: string[], prefix: string): { id: string } | { error: string } {
  if (prefix.length < 6) return { error: "id terlalu pendek (min 6 karakter)" };
  const exact = ids.find((i) => i === prefix);
  if (exact) return { id: exact };
  const hits = ids.filter((i) => i.startsWith(prefix));
  if (hits.length === 1) return { id: hits[0] };
  return { error: hits.length === 0 ? "id tidak ditemukan" : "id ambigu, tulis lebih panjang" };
}

/** Deteksi string yang tampak seperti private key (64 hex, dengan/tanpa 0x). Bisa false-positive (mis. hash); sengaja konservatif. */
export function looksLikePrivateKey(text: string): boolean {
  return /(?<![0-9a-fA-F])(0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(text);
}

export const isAddress = (s: string | undefined): s is string => /^0x[0-9a-fA-F]{40}$/.test(s ?? "");

/** Pecah teks panjang pada batas baris bila memungkinkan; setiap potongan <= SAFE_CHUNK. */
export function chunkText(text: string, max = SAFE_CHUNK): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest.length) out.push(rest);
  return out;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

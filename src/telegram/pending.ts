// Status sementara per user di Redis: konfirmasi aksi berisiko dan import wallet yang menunggu kunci.
import { randomInt } from "node:crypto";
import { getRedis } from "../redis";
import type { HlEnv } from "../types";

export const CONFIRM_TTL_SEC = 120;
export const IMPORT_TTL_SEC = 120;
const confirmKey = (userId: string) => `tg:confirm:${userId}`;
const importKey = (userId: string) => `tg:import:${userId}`;

export type ConfirmAction = "live" | "delete";
export type TakenConfirm = { status: "none" } | { status: "corrupt" } | { status: "ok"; action: string; accountId: string; code: string };

/** Simpan aksi yang menunggu /confirm; mengembalikan kode 6 digit. */
export async function setConfirm(userId: string, action: ConfirmAction, accountId: string): Promise<string> {
  const code = String(randomInt(100000, 1000000));
  await getRedis().set(confirmKey(userId), JSON.stringify({ action, accountId, code }), "EX", CONFIRM_TTL_SEC);
  return code;
}

/** Ambil dan hapus (sekali pakai, juga bila kode nanti salah). */
export async function takeConfirm(userId: string): Promise<TakenConfirm> {
  const redis = getRedis();
  const raw = await redis.get(confirmKey(userId));
  if (!raw) return { status: "none" };
  await redis.del(confirmKey(userId));
  try {
    const v = JSON.parse(raw);
    return { status: "ok", action: String(v.action), accountId: String(v.accountId), code: String(v.code) };
  } catch {
    return { status: "corrupt" };
  }
}

export interface PendingImport { env: HlEnv; label?: string }

export async function setPendingImport(userId: string, p: PendingImport): Promise<void> {
  await getRedis().set(importKey(userId), JSON.stringify(p), "EX", IMPORT_TTL_SEC);
}

/** Ambil dan hapus: pesan non-perintah berikutnya dari user dianggap sebagai kunci. */
export async function takePendingImport(userId: string): Promise<PendingImport | null> {
  const redis = getRedis();
  const raw = await redis.get(importKey(userId));
  if (!raw) return null;
  await redis.del(importKey(userId));
  try {
    const v = JSON.parse(raw);
    return v?.env === "TESTNET" || v?.env === "MAINNET" ? { env: v.env, label: typeof v.label === "string" ? v.label : undefined } : null;
  } catch {
    return null;
  }
}

export async function clearPendingImport(userId: string): Promise<void> {
  await getRedis().del(importKey(userId));
}

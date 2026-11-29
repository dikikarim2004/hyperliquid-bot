// Operasi akun yang dipakai bersama oleh REST API dan bot Telegram, supaya pengaman (verifikasi, mainnet,
// allowlist, posisi live terbuka) hanya ada di satu tempat.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { db } from "./db";
import { getEnv } from "./env";
import { encryptSecret } from "./crypto";
import { deepMerge } from "./accountConfig";
import { removeAccountSchedulers, syncAccountSchedulers } from "./queues";
import { infoCall } from "./hl/client";
import { liveBlocker } from "./rules/liveness";
import type { HlEnv } from "./types";

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export async function createGeneratedAccount(p: {
  userId: string; env: HlEnv; masterAddress: string; label?: string; telegramChatId?: string;
}): Promise<Result<any>> {
  const exists = await db().hlAccount.findUnique({ where: { userId_env: { userId: p.userId, env: p.env } } });
  if (exists) return { ok: false, status: 409, error: `akun ${p.env} sudah ada` };
  const key = generatePrivateKey();
  const agentAddress = privateKeyToAccount(key).address;
  const acc = await db().hlAccount.create({
    data: {
      userId: p.userId, env: p.env, label: p.label, masterAddress: p.masterAddress, agentAddress,
      agentKeyEnc: encryptSecret(key, getEnv().ENCRYPTION_KEY), telegramChatId: p.telegramChatId,
    },
  });
  return { ok: true, value: acc };
}

/** Verifikasi memakai info "userRole": role "agent" memuat alamat user (master) yang menyetujui. */
export async function verifyAccount(acc: any): Promise<{ verified: boolean; role: any }> {
  const role: any = await infoCall(acc.env, "userRole", (c) => (c as any).userRole({ user: acc.agentAddress }));
  const verified = role?.role === "agent" && String(role?.data?.user).toLowerCase() === String(acc.masterAddress).toLowerCase();
  await db().hlAccount.update({ where: { id: acc.id }, data: { agentVerified: verified } });
  return { verified, role };
}

/** Cek apakah akun boleh dipindah ke live (tanpa mengubah apa pun). */
export async function checkLiveEligibility(acc: any): Promise<{ status: number; error: string } | null> {
  const user: any = await db().user.findUnique({ where: { id: acc.userId } });
  return liveBlocker({
    agentVerified: acc.agentVerified, env: acc.env as HlEnv,
    allowMainnetLive: getEnv().ALLOW_MAINNET_LIVE, userMainnetAllowed: user?.mainnetAllowed === true,
  });
}

export async function setDryRun(acc: any, dryRun: boolean): Promise<Result<any>> {
  if (!dryRun) {
    const b = await checkLiveEligibility(acc);
    if (b) return { ok: false, status: b.status, error: b.error };
  }
  return { ok: true, value: await db().hlAccount.update({ where: { id: acc.id }, data: { dryRun } }) };
}

export async function setActive(acc: any, active: boolean): Promise<any> {
  const updated = await db().hlAccount.update({ where: { id: acc.id }, data: { active } });
  if (active) await syncAccountSchedulers(updated as any);
  else await removeAccountSchedulers(acc.id);
  return updated;
}

/** `patch` HARUS sudah lolos ConfigPatchSchema. */
export async function patchConfig(acc: any, patch: unknown): Promise<any> {
  const updated = await db().hlAccount.update({ where: { id: acc.id }, data: { config: deepMerge(acc.config ?? {}, patch) as any } });
  await syncAccountSchedulers(updated as any);
  return updated;
}

export async function countOpenRealPositions(accountId: string): Promise<number> {
  return db().position.count({ where: { accountId, status: "OPEN", simulated: false } });
}

/** Menghapus akun juga menghapus kunci API wallet terenkripsi; tolak bila masih ada posisi live terbuka. */
export async function deleteAccount(acc: any): Promise<Result<true>> {
  const n = await countOpenRealPositions(acc.id);
  if (n > 0) return { ok: false, status: 409, error: `masih ada ${n} posisi live terbuka; tutup dulu sebelum menghapus akun` };
  await removeAccountSchedulers(acc.id);
  await db().hlAccount.delete({ where: { id: acc.id } });
  return { ok: true, value: true };
}

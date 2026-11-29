// Operasi akun/wallet yang dipakai bersama oleh REST API dan bot Telegram, supaya pengaman (verifikasi, mainnet,
// allowlist, posisi live terbuka, duplikasi wallet) hanya ada di satu tempat.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { db } from "./db";
import { getEnv } from "./env";
import { encryptSecret } from "./crypto";
import { deepMerge } from "./accountConfig";
import { removeAccountSchedulers, syncAccountSchedulers } from "./queues";
import { charge, exchangeClient, infoCall } from "./hl/client";
import { liveBlocker } from "./rules/liveness";
import { MAX_WALLETS_PER_USER, isHexAddress, normalizeAddress, redactSecrets } from "./rules/wallets";
import { errMsg } from "./logger";
import type { HlEnv } from "./types";

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

const AGENT_NAME = "meridian-hl";

// ---------- daftar wallet & wallet aktif ----------
/** Urutan stabil (createdAt, lalu id) = nomor "#n" yang dilihat user di /wallets. */
export async function listWallets(userId: string): Promise<any[]> {
  return db().hlAccount.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

export async function setActiveWallet(userId: string, accountId: string): Promise<void> {
  await db().user.update({ where: { id: userId }, data: { activeAccountId: accountId } });
}

/** Wallet pertama user otomatis menjadi aktif; wallet berikutnya tidak mengubah pilihan. */
async function ensureActiveDefault(userId: string, accountId: string): Promise<void> {
  const u: any = await db().user.findUnique({ where: { id: userId } });
  if (!u?.activeAccountId) await setActiveWallet(userId, accountId);
}

async function findSameWallet(userId: string, env: HlEnv, master: string): Promise<any | null> {
  return db().hlAccount.findFirst({ where: { userId, env, masterAddress: { equals: master, mode: "insensitive" } } });
}

/** Wallet (env+master) yang sudah terverifikasi milik user LAIN: dua bot tidak boleh mengendalikan satu akun exchange. */
async function findOtherUserConflict(userId: string, env: HlEnv, master: string): Promise<any | null> {
  const rows: any[] = await db().hlAccount.findMany({ where: { env, masterAddress: { equals: master, mode: "insensitive" } } });
  return rows.find((r) => r.userId !== userId && r.agentVerified) ?? null;
}

// ---------- pembuatan wallet ----------
/** Wallet baru TANPA private key dari user: server membuat API wallet, user menyetujuinya sendiri dari mesinnya. */
export async function createGeneratedAccount(p: {
  userId: string; env: HlEnv; masterAddress: string; label?: string; telegramChatId?: string;
}): Promise<Result<any>> {
  const master = normalizeAddress(p.masterAddress);
  if (await findSameWallet(p.userId, p.env, master)) return fail(409, `wallet ${p.env} dengan alamat itu sudah ada`);
  if ((await listWallets(p.userId)).length >= MAX_WALLETS_PER_USER) return fail(409, `batas ${MAX_WALLETS_PER_USER} wallet per user tercapai`);
  const key = generatePrivateKey();
  const agentAddress = privateKeyToAccount(key).address;
  const acc = await db().hlAccount.create({
    data: {
      userId: p.userId, env: p.env, label: p.label, masterAddress: master, agentAddress,
      agentKeyEnc: encryptSecret(key, getEnv().ENCRYPTION_KEY), telegramChatId: p.telegramChatId,
    },
  });
  await ensureActiveDefault(p.userId, acc.id);
  return { ok: true, value: acc };
}

export interface ImportOutcome { account: any; kind: "agent" | "master"; verified: boolean }

/**
 * Import wallet dari PRIVATE KEY. Jenis kunci ditentukan dari exchange (info userRole untuk alamat turunannya):
 *  - "agent": kunci API wallet. Disimpan terenkripsi; master = data.user dari exchange.
 *  - "user" : kunci wallet utama. Dipakai SEKALI untuk approveAgent ke API wallet baru yang dibuat server;
 *             kunci utama TIDAK disimpan, hanya kunci API wallet baru (terenkripsi).
 *  - "missing"/"vault"/"subAccount"/lainnya: ditolak, tanpa efek apa pun.
 * Semua pengecekan duplikasi dilakukan SEBELUM aksi on-chain. Pesan error disamarkan dari pola private key.
 */
export async function importWalletByKey(p: {
  user: { id: string }; env: HlEnv; privateKey: `0x${string}`; label?: string; chatId: string;
}): Promise<Result<ImportOutcome>> {
  try {
    let derived: string;
    try { derived = privateKeyToAccount(p.privateKey).address; } catch { return fail(400, "private key tidak valid"); }

    if ((await listWallets(p.user.id)).length >= MAX_WALLETS_PER_USER) return fail(409, `batas ${MAX_WALLETS_PER_USER} wallet per user tercapai`);

    const role: any = await infoCall(p.env, "userRole", (c) => (c as any).userRole({ user: derived }));
    const kind: "agent" | "master" | null = role?.role === "agent" ? "agent" : role?.role === "user" ? "master" : null;
    if (!kind) {
      if (role?.role === "missing") return fail(404, `alamat dari kunci ini belum pernah dipakai di Hyperliquid ${p.env}. Pastikan jaringan (testnet/mainnet) benar dan wallet sudah punya aktivitas/deposit.`);
      return fail(400, `tipe akun "${String(role?.role)}" tidak didukung (hanya wallet biasa atau API wallet)`);
    }

    const master = kind === "agent" ? normalizeAddress(String(role?.data?.user ?? "")) : normalizeAddress(derived);
    if (!isHexAddress(master)) return fail(502, "exchange tidak mengembalikan alamat master yang valid");

    if (await findSameWallet(p.user.id, p.env, master)) return fail(409, `wallet ${p.env} ${master} sudah ada di akun Anda. Hapus dulu bila ingin mengimpor ulang.`);
    if (await findOtherUserConflict(p.user.id, p.env, master)) return fail(409, "wallet ini sudah terdaftar dan terverifikasi pada pengguna lain");

    let agentKey: `0x${string}`;
    let agentAddress: string;
    let verified: boolean;
    if (kind === "agent") {
      agentKey = p.privateKey;
      agentAddress = derived;
      verified = true; // baru saja dikonfirmasi exchange: role agent milik master di atas
    } else {
      agentKey = generatePrivateKey();
      agentAddress = privateKeyToAccount(agentKey).address;
      try {
        await charge(1);
        await exchangeClient(p.env, p.privateKey).approveAgent({ agentAddress, agentName: AGENT_NAME } as any);
      } catch (e) {
        return fail(502, `approveAgent gagal: ${redactSecrets(errMsg(e))}`);
      }
      const r: any = await infoCall(p.env, "userRole", (c) => (c as any).userRole({ user: agentAddress }));
      verified = r?.role === "agent" && normalizeAddress(String(r?.data?.user)) === master;
    }

    const acc = await db().hlAccount.create({
      data: {
        userId: p.user.id, env: p.env, label: p.label, masterAddress: master, agentAddress,
        agentKeyEnc: encryptSecret(agentKey, getEnv().ENCRYPTION_KEY), agentVerified: verified, telegramChatId: p.chatId,
      },
    });
    await ensureActiveDefault(p.user.id, acc.id);
    return { ok: true, value: { account: acc, kind, verified } };
  } catch (e) {
    return fail(500, redactSecrets(errMsg(e)));
  }
}

// ---------- operasi akun ----------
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
    if (b) return fail(b.status, b.error);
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
  if (n > 0) return fail(409, `masih ada ${n} posisi live terbuka; tutup dulu sebelum menghapus akun`);
  await removeAccountSchedulers(acc.id);
  await db().user.updateMany({ where: { id: acc.userId, activeAccountId: acc.id }, data: { activeAccountId: null } });
  await db().hlAccount.delete({ where: { id: acc.id } });
  return { ok: true, value: true };
}

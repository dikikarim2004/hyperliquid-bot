// Menu /wallets: daftar, import via private key, pilih wallet aktif, hapus.
// Kunci yang masuk TIDAK pernah ditulis ke log atau balasan; pesannya dihapus oleh dispatch sebelum diproses.
import { db } from "../db";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { countOpenRealPositions, importWalletByKey, listWallets, setActiveWallet } from "../accountService";
import { MAX_WALLETS_PER_USER, parsePrivateKey, redactSecrets, shortAddr } from "../rules/wallets";
import type { HlEnv } from "../types";
import { walletKeyboard, walletMenuText, walletTag, type WalletView } from "./menu";
import { CONFIRM_TTL_SEC, IMPORT_TTL_SEC, setConfirm, setPendingImport, type PendingImport } from "./pending";
import { allow, redisCounter } from "./ratelimit";
import { parseEnvName } from "./parse";
import type { Incoming, Reply } from "./types";
import { modeText } from "./view";

export async function walletMenu(user: any, note?: string): Promise<Reply> {
  const ws = await listWallets(user.id);
  const views: WalletView[] = ws.map((a) => ({
    id: a.id, env: a.env, label: a.label, masterAddress: a.masterAddress,
    agentVerified: a.agentVerified, active: a.active, modeText: modeText(a, user),
  }));
  const text = `${walletMenuText(views, user.activeAccountId)}\n\nMAINNET live: allowlist ${user.mainnetAllowed ? "ya" : "belum"} | server ${getEnv().ALLOW_MAINNET_LIVE ? "mengizinkan" : "mematikan"} live MAINNET`;
  return { text: note ? `${note}\n\n${text}` : text, keyboard: walletKeyboard(ws, user.activeAccountId) };
}

const NUM = /^#?(\d+)$/;

/** Nomor "#n" -> wallet (urutan sama dengan menu). */
async function walletByNumber(user: any, token: string | undefined): Promise<{ acc: any; n: number } | { error: string }> {
  const m = NUM.exec(token ?? "");
  if (!m) return { error: "Tulis nomor wallet, mis. #2 (lihat /wallets)." };
  const ws = await listWallets(user.id);
  const n = Number(m[1]);
  return n >= 1 && n <= ws.length ? { acc: ws[n - 1], n } : { error: `Wallet #${n} tidak ada. Lihat /wallets.` };
}

export async function cmdWallets(user: any, m: Incoming, args: string[]): Promise<Reply> {
  const sub = (args[0] ?? "list").toLowerCase();
  if (sub === "list") return walletMenu(user);

  if (sub === "import") {
    const env = parseEnvName(args[1]);
    if (!env) return { text: "Format: /wallets import <testnet|mainnet> [label]" };
    return startImport(user, m, env, args.slice(2).join(" ").trim().slice(0, 60) || undefined);
  }

  if (sub === "use") {
    const w = await walletByNumber(user, args[1]);
    if ("error" in w) return { text: w.error };
    await setActiveWallet(user.id, w.acc.id);
    return walletMenu({ ...user, activeAccountId: w.acc.id }, `Wallet aktif sekarang: ${walletTag(w.n, w.acc)}${w.acc.env === "MAINNET" ? " (MAINNET: dana sungguhan bila nanti live)" : ""}`);
  }

  if (sub === "remove") {
    const w = await walletByNumber(user, args[1]);
    if ("error" in w) return { text: w.error };
    const real = await countOpenRealPositions(w.acc.id);
    if (real > 0) return { text: `Tidak bisa menghapus ${walletTag(w.n, w.acc)}: masih ada ${real} posisi live terbuka. /close dulu.` };
    const code = await setConfirm(m.userId, "delete", w.acc.id);
    return { text: `Ini menghapus wallet ${walletTag(w.n, w.acc)} beserta kunci API wallet terenkripsi dan seluruh riwayatnya. Kirim dalam ${CONFIRM_TTL_SEC} detik: /confirm ${code}` };
  }

  return walletMenu(user, "Subperintah tidak dikenal.");
}

export async function startImport(user: any, m: Incoming, env: HlEnv, label?: string): Promise<Reply> {
  if ((await listWallets(user.id)).length >= MAX_WALLETS_PER_USER) return { text: `Batas ${MAX_WALLETS_PER_USER} wallet tercapai. Hapus salah satu dulu: /wallets remove #nomor` };
  if (!(await allow(redisCounter(getRedis()), `tg:imp:${m.userId}`, 5, 600))) return { text: "Terlalu banyak percobaan import. Coba lagi dalam beberapa menit." };
  await setPendingImport(m.userId, { env, label });
  return {
    text: [
      `Import wallet ${env}.`,
      "",
      `Kirim private key sebagai PESAN BERIKUTNYA (berlaku ${IMPORT_TTL_SEC} detik), atau /cancel untuk batal.`,
      "",
      "Baca dulu:",
      "- Disarankan mengirim private key API Wallet (agent) Hyperliquid, bukan kunci wallet utama: API wallet bisa trading tetapi tidak bisa menarik dana.",
      "- Jika Anda mengirim kunci wallet utama, bot memakainya SEKALI untuk menyetujui API wallet baru, tidak menyimpannya, dan hanya menyimpan kunci API wallet baru (terenkripsi). Tetap saja kunci utama sempat melewati Telegram dan server bot.",
      "- Saya akan menghapus pesan kunci Anda; bila gagal, hapus manual segera.",
      "- Pakai wallet khusus dengan dana secukupnya. Bukan saran keuangan.",
    ].join("\n"),
  };
}

/** Memproses pesan yang berisi kunci (pesannya sudah dihapus oleh pemanggil). */
export async function handleKeyImport(user: any, m: Incoming, pending: PendingImport, text: string): Promise<Reply> {
  const key = parsePrivateKey(text);
  if (!key) return { text: "Itu bukan private key yang valid (harus 64 karakter hex, boleh diawali 0x). Import dibatalkan." };
  const r = await importWalletByKey({ user, env: pending.env, privateKey: key, label: pending.label, chatId: m.chatId });
  if (!r.ok) return { text: `Import gagal: ${redactSecrets(r.error)}` };

  const { account, kind, verified } = r.value;
  const ws = await listWallets(user.id);
  const n = ws.findIndex((w) => w.id === account.id) + 1;
  const fresh: any = await db().user.findUnique({ where: { id: user.id } });
  const lines = [
    `Wallet ${walletTag(n, account)} diimpor.`,
    kind === "agent"
      ? `Jenis kunci: API wallet. Disimpan terenkripsi. Master: ${shortAddr(account.masterAddress)}.`
      : `Jenis kunci: wallet utama. Dipakai sekali untuk menyetujui API wallet baru (${shortAddr(account.agentAddress)}); kunci utama TIDAK disimpan.`,
    verified ? "API wallet terverifikasi." : "API wallet belum terbaca terverifikasi di exchange; coba /verify beberapa saat lagi.",
    "Mode: dry-run, belum aktif. Mulai dengan /activate; live: /mode live.",
  ];
  return walletMenu(fresh ?? user, lines.join("\n"));
}

/** Tombol inline. Identitas = callback_query.from (dikirim sebagai m.userId); id wallet selalu dicocokkan ke pemiliknya. */
export async function handleCallback(user: any, m: Incoming, data: string): Promise<Reply> {
  const [kind, arg] = data.split(":");
  if (kind === "wl") return walletMenu(user);
  if (kind === "wi") {
    const env = arg === "t" ? "TESTNET" : arg === "m" ? "MAINNET" : null;
    return env ? startImport(user, m, env) : { text: "Tombol tidak dikenal." };
  }
  if (kind === "wu") {
    if (!arg || !/^[A-Za-z0-9]{10,40}$/.test(arg)) return { text: "Tombol tidak valid." };
    const ws = await listWallets(user.id);
    const idx = ws.findIndex((w) => w.id === arg);
    if (idx < 0) return { text: "Wallet tidak ditemukan (mungkin sudah dihapus). Buka /wallets lagi." };
    await setActiveWallet(user.id, arg);
    return walletMenu({ ...user, activeAccountId: arg }, `Wallet aktif sekarang: ${walletTag(idx + 1, ws[idx])}${ws[idx].env === "MAINNET" ? " (MAINNET)" : ""}`);
  }
  return { text: "Tombol tidak dikenal." };
}

// Logika perintah bot Telegram. Satu pesan masuk -> satu balasan (teks + tombol opsional).
// Semua operasi akun lewat accountService (pengaman yang sama dengan REST).
// Private key hanya diterima lewat alur /wallets import (lihat wallets.ts & dispatch.ts).
import { db } from "../db";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { resolveConfig } from "../accountConfig";
import {
  checkLiveEligibility, countOpenRealPositions, createGeneratedAccount, deleteAccount, listWallets, patchConfig, setActive, setDryRun, verifyAccount,
} from "../accountService";
import { isHexAddress, shortAddr } from "../rules/wallets";
import { QUEUE, enqueueNow } from "../queues";
import { agentLoop } from "../agent/loop";
import { getFunds, loadCtx } from "../trading";
import { buildConfigPatch } from "./setcfg";
import { allow, redisCounter } from "./ratelimit";
import { sendMessage } from "./api";
import { matchPrefix, parseCommand, parseEnvName, resolveWalletRef, shortId } from "./parse";
import { walletTag } from "./menu";
import { CONFIRM_TTL_SEC, clearPendingImport, setConfirm, takeConfirm } from "./pending";
import { cmdWallets, walletMenu } from "./wallets";
import { modeText } from "./view";
import type { Incoming, Reply } from "./types";

export type { Incoming, Reply } from "./types";

const HELP = `Meridian-HL bot (testnet / mainnet)

Wallet:
/wallets                 menu wallet (tombol) + wallet aktif
/wallets import <testnet|mainnet> [label]   import dengan private key
/wallets use #nomor      jadikan wallet aktif
/wallets remove #nomor   hapus wallet
/new <testnet|mainnet> <alamat_hyperliquid> [label]   buat wallet tanpa private key
/verify                  cek API wallet sudah disetujui

Pantau:
/status  /positions  /decisions  /config

Kontrol:
/activate  /pause  /mode dry|live
/set <path> <nilai>      contoh: /set risk.maxLeverage 3
/close <id_posisi>       id = 8 karakter dari /positions
/run screen|manage       picu satu siklus sekarang
/ask <pertanyaan>        tanya agen (read-only)
/confirm <kode>  /cancel

Semua perintah di atas bekerja pada WALLET AKTIF. Untuk wallet lain tulis #nomor atau testnet/mainnet di depan argumen, mis. /status #2 atau /mode mainnet live.
PENTING: kirim private key HANYA setelah /wallets import (pesannya saya hapus), jangan di waktu lain.`;

interface Picked { acc: any; idx: number; tag: string; rest: string[]; user: any }

async function pickAccount(user: any, args: string[]): Promise<Picked | { error: string }> {
  const wallets = await listWallets(user.id);
  const r = resolveWalletRef(args, wallets, user.activeAccountId);
  if ("error" in r) return { error: r.error };
  const acc = wallets[r.idx];
  return { acc, idx: r.idx + 1, tag: walletTag(r.idx + 1, acc), rest: r.rest, user };
}

const fmt = (n: unknown, d = 2) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(d) : "n/a");

async function withAccount(user: any, args: string[], fn: (a: Picked) => Promise<string>): Promise<string> {
  const p = await pickAccount(user, args);
  if ("error" in p) return p.error;
  return fn(p);
}

export async function handleMessage(m: Incoming): Promise<Reply> {
  const r = await routeMessage(m);
  return typeof r === "string" ? { text: r } : r;
}

async function routeMessage(m: Incoming): Promise<string | Reply> {
  const cmd = parseCommand(m.text, m.botUsername);
  if (!cmd) return "Kirim /help untuk daftar perintah.";
  await clearPendingImport(m.userId); // perintah apa pun membatalkan import yang menunggu kunci
  const isAdmin = getEnv().TELEGRAM_ADMIN_IDS.includes(m.userId);

  if (cmd.cmd === "start") {
    const user: any = await db().user.upsert({
      where: { telegramUserId: m.userId },
      update: { telegramUsername: m.username ?? null },
      create: { telegramUserId: m.userId, telegramUsername: m.username ?? null },
    });
    return { text: `Halo! Akun Anda siap.\n\n${HELP}`, ...(await walletMenuKeyboardOnly(user)) };
  }
  if (cmd.cmd === "help") return HELP;
  if (cmd.cmd === "cancel") return "Dibatalkan.";

  const user: any = await db().user.findUnique({ where: { telegramUserId: m.userId } });
  if (!user) return "Kirim /start dulu.";

  switch (cmd.cmd) {
    case "wallets": case "accounts": return cmdWallets(user, m, cmd.cmd === "accounts" ? [] : cmd.args);
    case "new": return cmdNew(user, m, cmd.args);
    case "verify": return withAccount(user, cmd.args, cmdVerify);
    case "status": return withAccount(user, cmd.args, cmdStatus);
    case "positions": return withAccount(user, cmd.args, cmdPositions);
    case "decisions": return withAccount(user, cmd.args, cmdDecisions);
    case "config": return withAccount(user, cmd.args, async (a) => `${a.tag}\n${JSON.stringify(resolveConfig(a.acc.config), null, 1)}`);
    case "set": return withAccount(user, cmd.args, cmdSet);
    case "activate": return withAccount(user, cmd.args, async (a) => {
      await setActive(a.acc, true);
      return `${a.tag}: auto-trading BERJALAN. Mode: ${modeText(a.acc, user)}. Jadwal screening/management/monitor dipasang.`;
    });
    case "pause": return withAccount(user, cmd.args, cmdPause);
    case "mode": return withAccount(user, cmd.args, (a) => cmdMode(a, m));
    case "close": return withAccount(user, cmd.args, cmdClose);
    case "run": return withAccount(user, cmd.args, cmdRun);
    case "ask": return withAccount(user, cmd.args, (a) => cmdAsk(a, m));
    case "delete": return withAccount(user, cmd.args, (a) => cmdDelete(a, m));
    case "confirm": return cmdConfirm(user, m, cmd.args);
    case "allow": return isAdmin ? cmdAllow(cmd.args, true) : "Perintah ini hanya untuk admin.";
    case "deny": return isAdmin ? cmdAllow(cmd.args, false) : "Perintah ini hanya untuk admin.";
    case "users": return isAdmin ? cmdUsers() : "Perintah ini hanya untuk admin.";
    default: return "Perintah tidak dikenal. Kirim /help.";
  }
}

/** /start menampilkan tombol menu wallet tanpa mengulang teks daftar. */
async function walletMenuKeyboardOnly(user: any): Promise<{ keyboard?: Reply["keyboard"] }> {
  const r = await walletMenu(user);
  return { keyboard: r.keyboard };
}

// ---------- onboarding ----------
async function cmdNew(user: any, m: Incoming, args: string[]): Promise<string> {
  const e = parseEnvName(args[0]);
  if (!e || !isHexAddress(args[1])) return "Format: /new <testnet|mainnet> <alamat_hyperliquid_anda 0x...> [label]\nAlamat = alamat AKUN Hyperliquid Anda (bukan private key). Punya private key? Pakai /wallets import.";
  const r = await createGeneratedAccount({ userId: user.id, env: e, masterAddress: args[1], label: args.slice(2).join(" ").slice(0, 60) || undefined, telegramChatId: m.chatId });
  if (!r.ok) return r.error;
  const a = r.value;
  const ws = await listWallets(user.id);
  const n = ws.findIndex((w) => w.id === a.id) + 1;
  return [
    `Wallet ${walletTag(n, a)} dibuat (mode dry-run, belum berjalan).`,
    `API wallet (agent): ${a.agentAddress}`,
    "",
    "Langkah berikut dilakukan DI MESIN ANDA SENDIRI (jangan kirim private key utama di sini):",
    `MASTER_PRIVATE_KEY=0x... AGENT_ADDRESS=${a.agentAddress} HL_ENV=${e} npm run approve-agent`,
    "",
    `Lalu kirim: /verify #${n}`,
    e === "MAINNET"
      ? "MAINNET: wallet tetap dry-run sampai admin memasukkan Anda ke allowlist dan server mengizinkan live."
      : "TESTNET: Anda bisa langsung /activate dalam dry-run tanpa dana.",
  ].join("\n");
}

async function cmdVerify(a: Picked): Promise<string> {
  const r = await verifyAccount(a.acc);
  if (r.verified) return `${a.tag}: API wallet TERVERIFIKASI. Lanjut: /activate #${a.idx}`;
  return `${a.tag}: belum terverifikasi. Respons exchange (role): ${JSON.stringify(r.role)}\nPastikan approve-agent sudah dijalankan untuk agent ${a.acc.agentAddress} pada env ${a.acc.env}.`;
}

// ---------- pantau ----------
async function cmdStatus(a: Picked): Promise<string> {
  const ctx = await loadCtx(a.acc.id);
  const f = await getFunds(ctx);
  const open = await db().position.count({ where: { accountId: a.acc.id, status: "OPEN" } });
  const real = await countOpenRealPositions(a.acc.id);
  return [
    `${a.tag}${a.user.activeAccountId === a.acc.id ? " [AKTIF]" : ""} | mode: ${modeText(a.acc, a.user)} | auto-trading: ${a.acc.active ? "berjalan" : "jeda"}`,
    `ekuitas: $${fmt(f.equityUsd)} | perp tersedia: $${fmt(f.perpAvailableUsd)} | spot USDC tersedia: $${fmt(f.spotAvailableUsd)}`,
    `posisi terbuka: ${open} (nyata di exchange: ${real})`,
    ctx.live ? "" : "Catatan: saldo di atas adalah paper equity (dry-run), bukan saldo exchange.",
  ].filter(Boolean).join("\n");
}

async function cmdPositions(a: Picked): Promise<string> {
  const open: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "OPEN" }, orderBy: { openedAt: "desc" }, take: 15 });
  const closed: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "CLOSED" }, orderBy: { closedAt: "desc" }, take: 5 });
  const line = (p: any) => `${shortId(p.id)} ${p.simulated ? "[DRY]" : "[LIVE]"} ${p.market} ${p.side} ${p.coin} @ ${p.entryPx}`;
  const o = open.length ? open.map((p) => `${line(p)} | SL ${p.slPct}% | PnL ${fmt(p.lastPnlPct)}%`).join("\n") : "(tidak ada)";
  const c = closed.length ? closed.map((p) => `${line(p)} | $${fmt(p.realizedPnlUsd)} | ${p.closeReason ?? ""}`).join("\n") : "(belum ada)";
  return `${a.tag}\nTERBUKA:\n${o}\n\nTERAKHIR DITUTUP:\n${c}`;
}

async function cmdDecisions(a: Picked): Promise<string> {
  const rows: any[] = await db().decision.findMany({ where: { accountId: a.acc.id }, orderBy: { createdAt: "desc" }, take: 8 });
  if (!rows.length) return `${a.tag}: belum ada keputusan.`;
  return `${a.tag}\n` + rows.map((d) => `${d.createdAt.toISOString().slice(5, 16).replace("T", " ")} ${d.type} ${d.coin ?? ""} ${d.summary}${d.reason ? ` — ${String(d.reason).slice(0, 120)}` : ""}`).join("\n");
}

// ---------- kontrol ----------
async function cmdSet(a: Picked): Promise<string> {
  const [path, ...v] = a.rest;
  const value = v.join(" ");
  if (!path || !value) return "Format: /set [#n|env] <path> <nilai>\nContoh: /set risk.maxLeverage 3\nLihat kunci yang ada dengan /config.";
  const b = buildConfigPatch(path, value);
  if ("error" in b) return `Ditolak: ${b.error}`;
  await patchConfig(a.acc, b.patch);
  return `OK ${a.tag}: ${path} = ${JSON.stringify(b.value)}`;
}

async function cmdPause(a: Picked): Promise<string> {
  const real = await countOpenRealPositions(a.acc.id);
  await setActive(a.acc, false);
  return real > 0
    ? `${a.tag} DIJEDA, tetapi ada ${real} posisi live terbuka yang kini TIDAK dipantau bot. Stop loss exchange (perp) tetap aktif; spot tidak punya stop loss di exchange. Pertimbangkan /close dulu atau /activate lagi.`
    : `${a.tag} dijeda. Jadwal dilepas.`;
}

async function cmdMode(a: Picked, m: Incoming): Promise<string> {
  const want = a.rest[0]?.toLowerCase();
  if (want !== "dry" && want !== "live") return "Format: /mode [#n|env] dry|live";
  if (want === "dry") {
    const r = await setDryRun(a.acc, true);
    if (!r.ok) return r.error;
    const real = await countOpenRealPositions(a.acc.id);
    return `${a.tag}: mode dry-run. Posisi baru hanya simulasi.${real ? ` ${real} posisi live yang sudah terbuka TETAP dikelola lewat exchange sampai tertutup.` : ""}`;
  }
  if (!a.acc.dryRun) return `${a.tag} sudah dalam mode live (diminta).`;
  const blocked = await checkLiveEligibility(a.acc);
  if (blocked) return `Tidak bisa live (${a.tag}): ${blocked.error}`;
  if (a.acc.env === "TESTNET") {
    const r = await setDryRun(a.acc, false);
    return r.ok ? `${a.tag}: mode LIVE (order sungguhan di testnet).` : r.error;
  }
  const code = await setConfirm(m.userId, "live", a.acc.id);
  const c = resolveConfig(a.acc.config);
  const cap = getEnv().MAINNET_NOTIONAL_CAP_USD;
  return [
    `PERINGATAN: ini akan mengirim order SUNGGUHAN dengan dana MAINNET dari wallet ${a.tag}.`,
    `Batas per posisi: $${cap > 0 ? Math.min(c.risk.maxPositionNotionalUsd, cap) : c.risk.maxPositionNotionalUsd} | leverage maks ${c.risk.maxLeverage}x | SL ${c.exits.stopLossPct}% | risiko ${c.risk.riskPerTradePct}% ekuitas/trade | rugi harian maks ${c.risk.maxDailyLossPct}%.`,
    "Pastikan Anda sudah menjalankan dry-run dan testnet dengan hasil yang Anda pahami. Bukan saran keuangan.",
    `Untuk melanjutkan kirim dalam ${CONFIRM_TTL_SEC} detik: /confirm ${code}`,
  ].join("\n");
}

async function cmdClose(a: Picked): Promise<string> {
  if (!a.rest[0]) return "Format: /close [#n|env] <id_posisi>. Lihat id di /positions.";
  const open: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "OPEN" }, select: { id: true } });
  const hit = matchPrefix(open.map((p) => p.id), a.rest[0]);
  if ("error" in hit) return hit.error;
  await enqueueNow(QUEUE.ACTION, "close-position", a.acc.id, { positionId: hit.id });
  return `${a.tag}: perintah tutup posisi ${shortId(hit.id)} dimasukkan ke antrian. Hasil akan dikirim sebagai notifikasi.`;
}

async function cmdRun(a: Picked): Promise<string> {
  const kind = a.rest[0]?.toLowerCase();
  if (kind !== "screen" && kind !== "manage") return "Format: /run [#n|env] screen|manage";
  if (!a.acc.active) return `${a.tag} belum berjalan. Kirim /activate #${a.idx} dulu.`;
  await enqueueNow(QUEUE.ACTION, `run-${kind}`, a.acc.id);
  return `${a.tag}: siklus ${kind} dimasukkan ke antrian. Cek hasilnya di /decisions.`;
}

async function cmdAsk(a: Picked, m: Incoming): Promise<string> {
  const q = a.rest.join(" ").trim();
  if (!q) return "Format: /ask [#n|env] <pertanyaan>";
  if (q.length > 2000) return "Pertanyaan terlalu panjang (maks 2000 karakter).";
  if (!(await allow(redisCounter(getRedis()), `tg:ask:${m.userId}`, 5, 600))) return "Batas /ask tercapai (5 per 10 menit). Coba lagi nanti.";
  const res = await agentLoop(await loadCtx(a.acc.id), "GENERAL", q);
  return res.text || "(agen tidak memberi jawaban teks)";
}

async function cmdDelete(a: Picked, m: Incoming): Promise<string> {
  const real = await countOpenRealPositions(a.acc.id);
  if (real > 0) return `Tidak bisa menghapus ${a.tag}: masih ada ${real} posisi live terbuka. /close dulu.`;
  const code = await setConfirm(m.userId, "delete", a.acc.id);
  return `Ini menghapus wallet ${a.tag} beserta kunci API wallet terenkripsi dan seluruh riwayatnya. Kirim dalam ${CONFIRM_TTL_SEC} detik: /confirm ${code}`;
}

async function cmdConfirm(user: any, m: Incoming, args: string[]): Promise<string> {
  const t = await takeConfirm(m.userId); // sekali pakai, juga bila kode salah
  if (t.status === "none") return "Tidak ada aksi yang menunggu konfirmasi (atau sudah kedaluwarsa).";
  if (t.status === "corrupt") return "Data konfirmasi rusak; ulangi perintahnya.";
  if (args[0] !== t.code) return "Kode salah. Aksi dibatalkan; ulangi perintahnya bila masih diperlukan.";
  const acc: any = await db().hlAccount.findFirst({ where: { id: t.accountId, userId: user.id } });
  if (!acc) return "Wallet tidak ditemukan.";
  const tag = `${acc.env} ${shortAddr(acc.masterAddress)}`;
  if (t.action === "live") {
    const r = await setDryRun(acc, false); // pengaman dicek ulang saat eksekusi
    return r.ok ? `${tag}: mode LIVE. Order sungguhan akan dikirim bila agen membuka posisi. Kembali ke simulasi: /mode ${acc.env.toLowerCase()} dry` : `Gagal: ${r.error}`;
  }
  if (t.action === "delete") {
    const r = await deleteAccount(acc);
    return r.ok ? `Wallet ${tag} dihapus.` : `Gagal: ${r.error}`;
  }
  return "Aksi tidak dikenal.";
}

// ---------- admin ----------
async function findUserByRef(ref: string): Promise<any | null> {
  return db().user.findFirst({ where: { OR: [{ telegramUserId: ref }, { email: ref }] } });
}

async function cmdAllow(args: string[], allowed: boolean): Promise<string> {
  const ref = args[0];
  if (!ref) return `Format: /${allowed ? "allow" : "deny"} <telegram_id | email>`;
  const target = await findUserByRef(ref);
  if (!target) return "User tidak ditemukan (user Telegram harus sudah mengirim /start).";
  await db().user.update({ where: { id: target.id }, data: { mainnetAllowed: allowed } });
  if (target.telegramUserId) {
    await sendMessage(target.telegramUserId, allowed
      ? "Admin menyetujui Anda untuk MAINNET live (tetap perlu ALLOW_MAINNET_LIVE di server dan /mode mainnet live + /confirm)."
      : "Akses MAINNET live Anda dicabut. Posisi live yang sudah terbuka tetap dikelola sampai tertutup.").catch(() => {});
  }
  return `${allowed ? "Disetujui" : "Dicabut"}: ${target.telegramUserId ? `tg:${target.telegramUserId}` : target.email}`;
}

async function cmdUsers(): Promise<string> {
  const rows: any[] = await db().user.findMany({ orderBy: { createdAt: "desc" }, take: 30, include: { accounts: { select: { env: true, dryRun: true, active: true } } } });
  if (!rows.length) return "Belum ada user.";
  return rows.map((u) => {
    const who = u.telegramUserId ? `tg:${u.telegramUserId}${u.telegramUsername ? ` @${u.telegramUsername}` : ""}` : u.email;
    const accs = u.accounts.map((a: any) => `${a.env}${a.active ? "+" : ""}${a.dryRun ? "(dry)" : "(live)"}`).join(" ") || "-";
    return `${who} | mainnet: ${u.mainnetAllowed ? "ya" : "tidak"} | ${accs}`;
  }).join("\n");
}

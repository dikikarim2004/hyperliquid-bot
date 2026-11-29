// Logika perintah bot Telegram. Satu pesan masuk -> satu string balasan.
// Semua operasi akun lewat accountService (pengaman yang sama dengan REST). Bot TIDAK PERNAH menerima private key.
import { randomInt } from "node:crypto";
import { db } from "../db";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { resolveConfig } from "../accountConfig";
import { computeLive } from "../rules/liveness";
import {
  checkLiveEligibility, countOpenRealPositions, createGeneratedAccount, deleteAccount, patchConfig, setActive, setDryRun, verifyAccount,
} from "../accountService";
import { QUEUE, enqueueNow } from "../queues";
import { agentLoop } from "../agent/loop";
import { getFunds, loadCtx } from "../trading";
import { buildConfigPatch } from "./setcfg";
import { allow, redisCounter } from "./ratelimit";
import { sendMessage } from "./api";
import { isAddress, matchPrefix, parseCommand, parseEnvName, shortId, splitEnvArg } from "./parse";

export interface Incoming { userId: string; chatId: string; username?: string; text: string; botUsername?: string }

const CONFIRM_TTL_SEC = 120;
const confirmKey = (userId: string) => `tg:confirm:${userId}`;

const HELP = `Meridian-HL bot (testnet / mainnet)

Mulai:
/new <testnet|mainnet> <alamat_hyperliquid_anda> [label]  buat akun (dry-run)
/verify [env]    cek API wallet sudah disetujui
/accounts        daftar akun & statusnya

Pantau:
/status [env]    ekuitas, saldo, mode
/positions [env] posisi terbuka & terakhir ditutup
/decisions [env] keputusan agen terbaru
/config [env]    tampilkan config

Kontrol:
/activate [env]  /pause [env]
/mode [env] dry|live
/set [env] <path> <nilai>   contoh: /set risk.maxLeverage 3
/close [env] <id_posisi>    id = 8 karakter dari /positions
/run [env] screen|manage    picu satu siklus sekarang
/ask [env] <pertanyaan>     tanya agen (read-only)
/delete [env]    hapus akun (butuh /confirm)
/confirm <kode>  konfirmasi aksi berisiko

[env] boleh dikosongkan bila Anda hanya punya satu akun.
PENTING: jangan pernah mengirim private key ke chat ini.`;

type Picked = { acc: any; rest: string[]; user: any } | { error: string };

async function pickAccount(user: any, args: string[]): Promise<Picked> {
  const accounts: any[] = await db().hlAccount.findMany({ where: { userId: user.id } });
  const sp = splitEnvArg(args, accounts.map((a) => a.env));
  if (sp.error || !sp.env) return { error: sp.error ?? "env tidak jelas" };
  const acc = accounts.find((a) => a.env === sp.env);
  if (!acc) return { error: `Anda belum punya akun ${sp.env}. Buat dengan: /new ${sp.env.toLowerCase()} 0xALAMAT_ANDA` };
  return { acc, rest: sp.rest, user };
}

function liveNow(acc: any, user: any): boolean {
  return computeLive({
    dryRun: acc.dryRun, agentVerified: acc.agentVerified, env: acc.env,
    allowMainnetLive: getEnv().ALLOW_MAINNET_LIVE, userMainnetAllowed: user.mainnetAllowed === true,
  });
}

function modeText(acc: any, user: any): string {
  if (liveNow(acc, user)) return "LIVE";
  if (!acc.dryRun) return "dry-run (live diminta tetapi belum memenuhi syarat)";
  return "dry-run";
}

const fmt = (n: unknown, d = 2) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(d) : "n/a");

export async function handleMessage(m: Incoming): Promise<string> {
  const cmd = parseCommand(m.text, m.botUsername);
  if (!cmd) return "Kirim /help untuk daftar perintah.";
  const env = getEnv();
  const isAdmin = env.TELEGRAM_ADMIN_IDS.includes(m.userId);

  if (cmd.cmd === "start") {
    await db().user.upsert({
      where: { telegramUserId: m.userId },
      update: { telegramUsername: m.username ?? null },
      create: { telegramUserId: m.userId, telegramUsername: m.username ?? null },
    });
    return `Halo! Akun Anda siap.\n\n${HELP}`;
  }
  if (cmd.cmd === "help") return HELP;

  const user: any = await db().user.findUnique({ where: { telegramUserId: m.userId } });
  if (!user) return "Kirim /start dulu.";

  switch (cmd.cmd) {
    case "new": return cmdNew(user, m, cmd.args);
    case "accounts": return cmdAccounts(user);
    case "verify": return withAccount(user, cmd.args, cmdVerify);
    case "status": return withAccount(user, cmd.args, cmdStatus);
    case "positions": return withAccount(user, cmd.args, cmdPositions);
    case "decisions": return withAccount(user, cmd.args, cmdDecisions);
    case "config": return withAccount(user, cmd.args, async (a) => JSON.stringify(resolveConfig(a.acc.config), null, 1));
    case "set": return withAccount(user, cmd.args, cmdSet);
    case "activate": return withAccount(user, cmd.args, async (a) => {
      await setActive(a.acc, true);
      return `Akun ${a.acc.env} AKTIF. Mode: ${modeText(a.acc, user)}. Jadwal screening/management/monitor dipasang.`;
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

async function withAccount(user: any, args: string[], fn: (a: { acc: any; rest: string[]; user: any }) => Promise<string>): Promise<string> {
  const p = await pickAccount(user, args);
  if ("error" in p) return p.error;
  return fn(p);
}

// ---------- onboarding ----------
async function cmdNew(user: any, m: Incoming, args: string[]): Promise<string> {
  const e = parseEnvName(args[0]);
  if (!e || !isAddress(args[1])) return "Format: /new <testnet|mainnet> <alamat_hyperliquid_anda 0x...> [label]\nAlamat = alamat AKUN Hyperliquid Anda (bukan private key).";
  const r = await createGeneratedAccount({ userId: user.id, env: e, masterAddress: args[1], label: args.slice(2).join(" ").slice(0, 60) || undefined, telegramChatId: m.chatId });
  if (!r.ok) return r.error;
  const a = r.value;
  return [
    `Akun ${e} dibuat (mode dry-run, belum aktif).`,
    `API wallet (agent): ${a.agentAddress}`,
    "",
    "Langkah berikut dilakukan DI MESIN ANDA SENDIRI (private key master tidak boleh dikirim ke bot ini):",
    `MASTER_PRIVATE_KEY=0x... AGENT_ADDRESS=${a.agentAddress} HL_ENV=${e} npm run approve-agent`,
    "",
    `Lalu kirim: /verify ${e.toLowerCase()}`,
    e === "MAINNET"
      ? "MAINNET: akun tetap dry-run sampai admin memasukkan Anda ke allowlist dan server mengizinkan live."
      : "TESTNET: Anda bisa langsung /activate dalam dry-run tanpa dana.",
  ].join("\n");
}

async function cmdAccounts(user: any): Promise<string> {
  const rows: any[] = await db().hlAccount.findMany({ where: { userId: user.id }, orderBy: { env: "asc" } });
  if (!rows.length) return "Belum ada akun. Buat dengan: /new testnet 0xALAMAT_ANDA";
  const lines = rows.map((a) =>
    `${a.env}${a.label ? ` (${a.label})` : ""}\n  master: ${a.masterAddress}\n  agent: ${a.agentAddress}\n  terverifikasi: ${a.agentVerified ? "ya" : "belum"} | aktif: ${a.active ? "ya" : "tidak"} | mode: ${modeText(a, user)}`);
  return lines.join("\n\n") + `\n\nAllowlist MAINNET: ${user.mainnetAllowed ? "ya" : "belum"} | live MAINNET di server: ${getEnv().ALLOW_MAINNET_LIVE ? "diizinkan" : "dimatikan"}`;
}

async function cmdVerify(a: { acc: any }): Promise<string> {
  const r = await verifyAccount(a.acc);
  if (r.verified) return `API wallet ${a.acc.env} TERVERIFIKASI. Lanjut: /activate ${a.acc.env.toLowerCase()}`;
  return `Belum terverifikasi. Respons exchange (role): ${JSON.stringify(r.role)}\nPastikan approve-agent sudah dijalankan untuk alamat agent ${a.acc.agentAddress} pada env ${a.acc.env}.`;
}

// ---------- pantau ----------
async function cmdStatus(a: { acc: any; user: any }): Promise<string> {
  const ctx = await loadCtx(a.acc.id);
  const f = await getFunds(ctx);
  const open = await db().position.count({ where: { accountId: a.acc.id, status: "OPEN" } });
  const real = await countOpenRealPositions(a.acc.id);
  return [
    `${a.acc.env} | mode: ${modeText(a.acc, a.user)} | aktif: ${a.acc.active ? "ya" : "tidak"}`,
    `ekuitas: $${fmt(f.equityUsd)} | perp tersedia: $${fmt(f.perpAvailableUsd)} | spot USDC tersedia: $${fmt(f.spotAvailableUsd)}`,
    `posisi terbuka: ${open} (nyata di exchange: ${real})`,
    ctx.live ? "" : "Catatan: saldo di atas adalah paper equity (dry-run), bukan saldo exchange.",
  ].filter(Boolean).join("\n");
}

async function cmdPositions(a: { acc: any }): Promise<string> {
  const open: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "OPEN" }, orderBy: { openedAt: "desc" }, take: 15 });
  const closed: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "CLOSED" }, orderBy: { closedAt: "desc" }, take: 5 });
  const line = (p: any) => `${shortId(p.id)} ${p.simulated ? "[DRY]" : "[LIVE]"} ${p.market} ${p.side} ${p.coin} @ ${p.entryPx}`;
  const o = open.length ? open.map((p) => `${line(p)} | SL ${p.slPct}% | PnL ${fmt(p.lastPnlPct)}%`).join("\n") : "(tidak ada)";
  const c = closed.length ? closed.map((p) => `${line(p)} | $${fmt(p.realizedPnlUsd)} | ${p.closeReason ?? ""}`).join("\n") : "(belum ada)";
  return `TERBUKA:\n${o}\n\nTERAKHIR DITUTUP:\n${c}`;
}

async function cmdDecisions(a: { acc: any }): Promise<string> {
  const rows: any[] = await db().decision.findMany({ where: { accountId: a.acc.id }, orderBy: { createdAt: "desc" }, take: 8 });
  if (!rows.length) return "Belum ada keputusan.";
  return rows.map((d) => `${d.createdAt.toISOString().slice(5, 16).replace("T", " ")} ${d.type} ${d.coin ?? ""} ${d.summary}${d.reason ? ` — ${String(d.reason).slice(0, 120)}` : ""}`).join("\n");
}

// ---------- kontrol ----------
async function cmdSet(a: { acc: any; rest: string[] }): Promise<string> {
  const [path, ...v] = a.rest;
  const value = v.join(" ");
  if (!path || !value) return "Format: /set [env] <path> <nilai>\nContoh: /set risk.maxLeverage 3\nLihat kunci yang ada dengan /config.";
  const b = buildConfigPatch(path, value);
  if ("error" in b) return `Ditolak: ${b.error}`;
  await patchConfig(a.acc, b.patch);
  return `OK ${a.acc.env}: ${path} = ${JSON.stringify(b.value)}`;
}

async function cmdPause(a: { acc: any }): Promise<string> {
  const real = await countOpenRealPositions(a.acc.id);
  await setActive(a.acc, false);
  return real > 0
    ? `Akun ${a.acc.env} DIJEDA, tetapi ada ${real} posisi live terbuka yang kini TIDAK dipantau bot. Stop loss exchange (perp) tetap aktif; spot tidak punya stop loss di exchange. Pertimbangkan /close dulu atau /activate lagi.`
    : `Akun ${a.acc.env} dijeda. Jadwal dilepas.`;
}

async function cmdMode(a: { acc: any; rest: string[]; user: any }, m: Incoming): Promise<string> {
  const want = a.rest[0]?.toLowerCase();
  if (want !== "dry" && want !== "live") return "Format: /mode [env] dry|live";
  if (want === "dry") {
    const r = await setDryRun(a.acc, true);
    if (!r.ok) return r.error;
    const real = await countOpenRealPositions(a.acc.id);
    return `Mode ${a.acc.env}: dry-run. Posisi baru hanya simulasi.${real ? ` ${real} posisi live yang sudah terbuka TETAP dikelola lewat exchange sampai tertutup.` : ""}`;
  }
  if (!a.acc.dryRun) return `Akun ${a.acc.env} sudah dalam mode live (diminta).`;
  const blocked = await checkLiveEligibility(a.acc);
  if (blocked) return `Tidak bisa live: ${blocked.error}`;
  if (a.acc.env === "TESTNET") {
    const r = await setDryRun(a.acc, false);
    return r.ok ? "Mode TESTNET: LIVE (order sungguhan di testnet)." : r.error;
  }
  const code = String(randomInt(100000, 1000000));
  await getRedis().set(confirmKey(m.userId), JSON.stringify({ action: "live", accountId: a.acc.id, code }), "EX", CONFIRM_TTL_SEC);
  const c = resolveConfig(a.acc.config);
  const cap = getEnv().MAINNET_NOTIONAL_CAP_USD;
  return [
    "PERINGATAN: ini akan mengirim order SUNGGUHAN dengan dana MAINNET.",
    `Batas per posisi: $${cap > 0 ? Math.min(c.risk.maxPositionNotionalUsd, cap) : c.risk.maxPositionNotionalUsd} | leverage maks ${c.risk.maxLeverage}x | SL ${c.exits.stopLossPct}% | risiko ${c.risk.riskPerTradePct}% ekuitas/trade | rugi harian maks ${c.risk.maxDailyLossPct}%.`,
    "Pastikan Anda sudah menjalankan dry-run dan testnet dengan hasil yang Anda pahami. Bukan saran keuangan.",
    `Untuk melanjutkan kirim dalam ${CONFIRM_TTL_SEC} detik: /confirm ${code}`,
  ].join("\n");
}

async function cmdClose(a: { acc: any; rest: string[] }): Promise<string> {
  if (!a.rest[0]) return "Format: /close [env] <id_posisi>. Lihat id di /positions.";
  const open: any[] = await db().position.findMany({ where: { accountId: a.acc.id, status: "OPEN" }, select: { id: true } });
  const hit = matchPrefix(open.map((p) => p.id), a.rest[0]);
  if ("error" in hit) return hit.error;
  await enqueueNow(QUEUE.ACTION, "close-position", a.acc.id, { positionId: hit.id });
  return `Perintah tutup posisi ${shortId(hit.id)} dimasukkan ke antrian. Hasil akan dikirim sebagai notifikasi.`;
}

async function cmdRun(a: { acc: any; rest: string[] }): Promise<string> {
  const kind = a.rest[0]?.toLowerCase();
  if (kind !== "screen" && kind !== "manage") return "Format: /run [env] screen|manage";
  if (!a.acc.active) return `Akun ${a.acc.env} belum aktif. Kirim /activate ${a.acc.env.toLowerCase()} dulu.`;
  await enqueueNow(QUEUE.ACTION, `run-${kind}`, a.acc.id);
  return `Siklus ${kind} dimasukkan ke antrian. Cek hasilnya di /decisions.`;
}

async function cmdAsk(a: { acc: any; rest: string[] }, m: Incoming): Promise<string> {
  const q = a.rest.join(" ").trim();
  if (!q) return "Format: /ask [env] <pertanyaan>";
  if (q.length > 2000) return "Pertanyaan terlalu panjang (maks 2000 karakter).";
  if (!(await allow(redisCounter(getRedis()), `tg:ask:${m.userId}`, 5, 600))) return "Batas /ask tercapai (5 per 10 menit). Coba lagi nanti.";
  const res = await agentLoop(await loadCtx(a.acc.id), "GENERAL", q);
  return res.text || "(agen tidak memberi jawaban teks)";
}

async function cmdDelete(a: { acc: any }, m: Incoming): Promise<string> {
  const real = await countOpenRealPositions(a.acc.id);
  if (real > 0) return `Tidak bisa menghapus: masih ada ${real} posisi live terbuka. /close dulu.`;
  const code = String(randomInt(100000, 1000000));
  await getRedis().set(confirmKey(m.userId), JSON.stringify({ action: "delete", accountId: a.acc.id, code }), "EX", CONFIRM_TTL_SEC);
  return `Ini menghapus akun ${a.acc.env} beserta kunci API wallet terenkripsi dan seluruh riwayatnya. Kirim dalam ${CONFIRM_TTL_SEC} detik: /confirm ${code}`;
}

async function cmdConfirm(user: any, m: Incoming, args: string[]): Promise<string> {
  const redis = getRedis();
  const raw = await redis.get(confirmKey(m.userId));
  if (!raw) return "Tidak ada aksi yang menunggu konfirmasi (atau sudah kedaluwarsa).";
  await redis.del(confirmKey(m.userId)); // sekali pakai, juga bila kode salah
  let pending: { action: string; accountId: string; code: string };
  try { pending = JSON.parse(raw); } catch { return "Data konfirmasi rusak; ulangi perintahnya."; }
  if (args[0] !== pending.code) return "Kode salah. Aksi dibatalkan; ulangi perintahnya bila masih diperlukan.";
  const acc: any = await db().hlAccount.findFirst({ where: { id: pending.accountId, userId: user.id } });
  if (!acc) return "Akun tidak ditemukan.";
  if (pending.action === "live") {
    const r = await setDryRun(acc, false); // pengaman dicek ulang saat eksekusi
    return r.ok ? `Mode ${acc.env}: LIVE. Order sungguhan akan dikirim bila agen membuka posisi. Kembali ke simulasi: /mode dry` : `Gagal: ${r.error}`;
  }
  if (pending.action === "delete") {
    const r = await deleteAccount(acc);
    return r.ok ? `Akun ${acc.env} dihapus.` : `Gagal: ${r.error}`;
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

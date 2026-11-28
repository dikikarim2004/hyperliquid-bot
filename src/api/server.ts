import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { db } from "../db";
import { getEnv } from "../env";
import { encryptSecret } from "../crypto";
import { deepMerge, resolveConfig } from "../accountConfig";
import { ConfigPatchSchema } from "./configSchema";
import { QUEUE, enqueueNow, removeAccountSchedulers, syncAccountSchedulers } from "../queues";
import { setRateLimiter, infoCall } from "../hl/client";
import { takeWeight } from "../hl/limiter";
import { getFunds, loadCtx } from "../trading";
import { agentLoop } from "../agent/loop";
import { errMsg, log } from "../logger";

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "alamat harus 0x + 40 hex");
const pk = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "private key harus 0x + 64 hex");

type Req = FastifyRequest & { userId?: string };

async function auth(req: Req, reply: FastifyReply) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return reply.code(401).send({ error: "token diperlukan" });
  try {
    const p = jwt.verify(h.slice(7), getEnv().JWT_SECRET) as { sub: string };
    req.userId = p.sub;
  } catch {
    return reply.code(401).send({ error: "token tidak valid" });
  }
}

async function ownAccount(req: Req, reply: FastifyReply): Promise<any | null> {
  const id = (req.params as any).id as string;
  const acc: any = await db().hlAccount.findFirst({ where: { id, userId: req.userId } });
  if (!acc) { reply.code(404).send({ error: "akun tidak ditemukan" }); return null; }
  return acc;
}

const publicAccount = (a: any) => ({
  id: a.id, env: a.env, label: a.label, masterAddress: a.masterAddress, agentAddress: a.agentAddress,
  agentVerified: a.agentVerified, active: a.active, dryRun: a.dryRun, telegramChatId: a.telegramChatId,
  config: resolveConfig(a.config), createdAt: a.createdAt,
}); // agentKeyEnc TIDAK pernah dikembalikan

async function main() {
  const env = getEnv();
  setRateLimiter(takeWeight);
  const app = Fastify({ logger: false });

  app.get("/health", async () => ({ ok: true }));

  // ---------- auth ----------
  const cred = z.object({ email: z.string().email(), password: z.string().min(8).max(128) });
  app.post("/auth/register", async (req, reply) => {
    const b = cred.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.flatten() });
    if (await db().user.findUnique({ where: { email: b.data.email } })) return reply.code(409).send({ error: "email sudah terdaftar" });
    const u = await db().user.create({ data: { email: b.data.email, passwordHash: await bcrypt.hash(b.data.password, 12) } });
    return { token: jwt.sign({ sub: u.id }, env.JWT_SECRET, { expiresIn: "7d" }) };
  });
  app.post("/auth/login", async (req, reply) => {
    const b = cred.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "input tidak valid" });
    const u = await db().user.findUnique({ where: { email: b.data.email } });
    if (!u || !(await bcrypt.compare(b.data.password, u.passwordHash))) return reply.code(401).send({ error: "email/password salah" });
    return { token: jwt.sign({ sub: u.id }, env.JWT_SECRET, { expiresIn: "7d" }) };
  });

  // ---------- akun Hyperliquid ----------
  app.get("/accounts", { preHandler: auth }, async (req: Req) => {
    const rows = await db().hlAccount.findMany({ where: { userId: req.userId } });
    return rows.map(publicAccount);
  });

  const createBody = z.object({
    env: z.enum(["TESTNET", "MAINNET"]), masterAddress: addr, label: z.string().max(60).optional(),
    agentPrivateKey: pk.optional(), telegramChatId: z.string().max(40).optional(),
  });
  app.post("/accounts", { preHandler: auth }, async (req: Req, reply) => {
    const b = createBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.flatten() });
    if (await db().hlAccount.findUnique({ where: { userId_env: { userId: req.userId!, env: b.data.env } } })) return reply.code(409).send({ error: `akun ${b.data.env} sudah ada` });
    const generated = !b.data.agentPrivateKey;
    const key = (b.data.agentPrivateKey ?? generatePrivateKey()) as `0x${string}`;
    const agentAddress = privateKeyToAccount(key).address;
    const acc = await db().hlAccount.create({
      data: { userId: req.userId!, env: b.data.env, label: b.data.label, masterAddress: b.data.masterAddress, agentAddress, agentKeyEnc: encryptSecret(key, env.ENCRYPTION_KEY), telegramChatId: b.data.telegramChatId },
    });
    return {
      account: publicAccount(acc),
      next: generated
        ? "API wallet dibuat server. Setujui agentAddress dari akun master (aksi approveAgent, lihat docs/IMPLEMENTASI.md & scripts/approve-agent.ts), lalu panggil POST /accounts/:id/verify."
        : "Panggil POST /accounts/:id/verify untuk memastikan API wallet sudah disetujui akun master.",
    };
  });

  // Verifikasi memakai info "userRole": respons role "agent" memuat alamat user (master) yang disetujui.
  app.post("/accounts/:id/verify", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const role: any = await infoCall(acc.env, "userRole", (c) => (c as any).userRole({ user: acc.agentAddress }));
    const ok = role?.role === "agent" && String(role?.data?.user).toLowerCase() === acc.masterAddress.toLowerCase();
    await db().hlAccount.update({ where: { id: acc.id }, data: { agentVerified: ok } });
    return { verified: ok, role };
  });

  app.patch("/accounts/:id/config", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const b = ConfigPatchSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.flatten() });
    const updated = await db().hlAccount.update({ where: { id: acc.id }, data: { config: deepMerge(acc.config ?? {}, b.data) as any } });
    await syncAccountSchedulers(updated as any);
    return publicAccount(updated);
  });

  app.patch("/accounts/:id/mode", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const b = z.object({ dryRun: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "dryRun (boolean) diperlukan" });
    if (!b.data.dryRun) {
      if (!acc.agentVerified) return reply.code(409).send({ error: "API wallet belum terverifikasi" });
      if (acc.env === "MAINNET" && !env.ALLOW_MAINNET_LIVE) return reply.code(403).send({ error: "trading live MAINNET dimatikan di server (ALLOW_MAINNET_LIVE=false)" });
    }
    return publicAccount(await db().hlAccount.update({ where: { id: acc.id }, data: { dryRun: b.data.dryRun } }));
  });

  app.post("/accounts/:id/activate", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const updated = await db().hlAccount.update({ where: { id: acc.id }, data: { active: true } });
    await syncAccountSchedulers(updated as any);
    return publicAccount(updated);
  });
  app.post("/accounts/:id/pause", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const updated = await db().hlAccount.update({ where: { id: acc.id }, data: { active: false } });
    await removeAccountSchedulers(acc.id);
    return publicAccount(updated);
  });
  app.delete("/accounts/:id", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    await removeAccountSchedulers(acc.id);
    await db().hlAccount.delete({ where: { id: acc.id } }); // kunci terenkripsi ikut terhapus
    return { ok: true };
  });

  // ---------- data ----------
  app.get("/accounts/:id/state", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    try { const f = await getFunds(await loadCtx(acc.id)); return { equityUsd: f.equityUsd, perpAvailableUsd: f.perpAvailableUsd, spotAvailableUsd: f.spotAvailableUsd, exchange: f.state ?? null }; }
    catch (e) { return reply.code(502).send({ error: errMsg(e) }); }
  });
  const list = (model: "position" | "decision" | "lesson" | "cycleRun", order: Record<string, "desc">) =>
    async (req: Req, reply: FastifyReply) => {
      const acc = await ownAccount(req, reply); if (!acc) return;
      const take = Math.min(Number((req.query as any).limit ?? 50), 200);
      return (db() as any)[model].findMany({ where: { accountId: acc.id }, orderBy: order, take });
    };
  app.get("/accounts/:id/positions", { preHandler: auth }, list("position", { openedAt: "desc" }));
  app.get("/accounts/:id/decisions", { preHandler: auth }, list("decision", { createdAt: "desc" }));
  app.get("/accounts/:id/lessons", { preHandler: auth }, list("lesson", { createdAt: "desc" }));
  app.get("/accounts/:id/runs", { preHandler: auth }, list("cycleRun", { startedAt: "desc" }));

  app.get("/accounts/:id/performance", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const rows: any[] = await db().position.findMany({ where: { accountId: acc.id, status: "CLOSED" } });
    const wins = rows.filter((p) => (p.realizedPnlUsd ?? 0) > 0).length;
    const pnl = rows.reduce((a, p) => a + (p.realizedPnlUsd ?? 0), 0);
    return { closed: rows.length, wins, winRatePct: rows.length ? (wins / rows.length) * 100 : null, realizedPnlUsd: pnl };
  });

  // ---------- aksi ----------
  app.post("/accounts/:id/positions/:pid/close", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const jobId = await enqueueNow(QUEUE.ACTION, "close-position", acc.id, { positionId: (req.params as any).pid });
    return { queued: true, jobId };
  });
  app.post("/accounts/:id/run/:kind", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const kind = (req.params as any).kind;
    if (!["screen", "manage"].includes(kind)) return reply.code(400).send({ error: "kind harus screen atau manage" });
    return { queued: true, jobId: await enqueueNow(QUEUE.ACTION, `run-${kind}`, acc.id) };
  });
  app.post("/accounts/:id/chat", { preHandler: auth }, async (req: Req, reply) => {
    const acc = await ownAccount(req, reply); if (!acc) return;
    const b = z.object({ message: z.string().min(1).max(2000) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "message diperlukan" });
    try { return await agentLoop(await loadCtx(acc.id), "GENERAL", b.data.message); }
    catch (e) { return reply.code(502).send({ error: errMsg(e) }); }
  });

  await app.listen({ host: env.API_HOST, port: env.API_PORT });
  log.info("API berjalan", { host: env.API_HOST, port: env.API_PORT });
}

main().catch((e) => { log.error("fatal", { error: String(e) }); process.exit(1); });

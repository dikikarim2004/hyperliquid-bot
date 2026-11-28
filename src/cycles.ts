import { db } from "./db";
import { agentLoop } from "./agent/loop";
import { closePosition, loadCtx, monitorAccount, recordDecision } from "./trading";
import { evolveThresholds } from "./learning/lessons";
import { withAccountLock } from "./lock";
import { errMsg, log } from "./logger";

async function run(accountId: string, kind: string, fn: () => Promise<string>): Promise<void> {
  const acc: any = await db().hlAccount.findUnique({ where: { id: accountId } });
  if (!acc || !acc.active) return;
  const r = await withAccountLock(accountId, 10 * 60_000, async () => {
    const row = await db().cycleRun.create({ data: { accountId, kind, status: "running" } });
    try {
      const summary = await fn();
      await db().cycleRun.update({ where: { id: row.id }, data: { status: "ok", summary: summary.slice(0, 1000), finishedAt: new Date() } });
    } catch (e) {
      log.error(`${kind} gagal`, { accountId, error: errMsg(e) });
      await db().cycleRun.update({ where: { id: row.id }, data: { status: "error", error: errMsg(e).slice(0, 1000), finishedAt: new Date() } });
    }
  });
  if (!r.ran) log.info(`${kind} dilewati: akun sedang dikunci`, { accountId });
}

export const runScreening = (accountId: string) => run(accountId, "screening", async () => {
  const ctx = await loadCtx(accountId);
  const res = await agentLoop(ctx, "SCREENER", "Jalankan siklus screening: cari peluang terbaik, buka satu posisi jika setup jelas, atau skip dengan alasan.");
  return res.text || `tools: ${res.toolsCalled.join(",")}`;
});

export const runManagement = (accountId: string) => run(accountId, "management", async () => {
  const ctx = await loadCtx(accountId);
  const open = await db().position.count({ where: { accountId, status: "OPEN" } });
  if (open === 0) return "tidak ada posisi terbuka";
  const res = await agentLoop(ctx, "MANAGER", "Jalankan siklus management: evaluasi setiap posisi terbuka; tutup bila tesis rusak, jika tidak catat hold.");
  return res.text || `tools: ${res.toolsCalled.join(",")}`;
});

export const runMonitor = (accountId: string) => run(accountId, "monitor", async () => monitorAccount(await loadCtx(accountId)));

export async function runManualClose(accountId: string, positionId: string): Promise<void> {
  await withAccountLock(accountId, 5 * 60_000, async () => {
    const ctx = await loadCtx(accountId);
    const pos = await db().position.findFirst({ where: { id: positionId, accountId } });
    if (!pos) return;
    await closePosition(ctx, pos, "manual (API)");
  });
}

export async function runEvolve(accountId: string): Promise<void> {
  const changes = await evolveThresholds(accountId);
  if (changes.length) await recordDecision(accountId, { role: "SYSTEM", type: "SKIP", summary: "evolusi threshold", reason: changes.join("; ") });
}

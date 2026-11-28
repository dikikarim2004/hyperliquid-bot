import { Worker } from "bullmq";
import { db } from "../db";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { QUEUE, syncAccountSchedulers } from "../queues";
import { runEvolve, runManagement, runManualClose, runMonitor, runScreening } from "../cycles";
import { setRateLimiter } from "../hl/client";
import { takeWeight } from "../hl/limiter";
import { log } from "../logger";

async function main() {
  const env = getEnv();
  setRateLimiter(takeWeight);
  const connection = getRedis();
  const opts = { connection, concurrency: env.WORKER_CONCURRENCY };

  const workers = [
    new Worker(QUEUE.SCREEN, async (job) => runScreening(job.data.accountId), opts),
    new Worker(QUEUE.MANAGE, async (job) => runManagement(job.data.accountId), opts),
    new Worker(QUEUE.MONITOR, async (job) => runMonitor(job.data.accountId), opts),
    new Worker(QUEUE.LEARN, async (job) => runEvolve(job.data.accountId), { connection, concurrency: 1 }),
    new Worker(QUEUE.ACTION, async (job) => {
      if (job.name === "close-position") return runManualClose(job.data.accountId, job.data.positionId);
      if (job.name === "run-screen") return runScreening(job.data.accountId);
      if (job.name === "run-manage") return runManagement(job.data.accountId);
    }, opts),
  ];
  for (const w of workers) {
    w.on("failed", (job, err) => log.error("job gagal", { queue: w.name, id: job?.id, error: err.message }));
    w.on("error", (err) => log.error("worker error", { queue: w.name, error: err.message }));
  }

  // Rekonsiliasi jadwal: idempotent, aman dijalankan setiap boot.
  const active: any[] = await db().hlAccount.findMany({ where: { active: true } });
  for (const a of active) await syncAccountSchedulers(a);
  log.info("worker berjalan", { activeAccounts: active.length, concurrency: env.WORKER_CONCURRENCY });

  const shutdown = async () => {
    log.info("shutdown...");
    await Promise.all(workers.map((w) => w.close()));
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => { log.error("fatal", { error: String(e) }); process.exit(1); });

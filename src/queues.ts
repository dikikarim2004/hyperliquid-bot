import { Queue } from "bullmq";
import { getRedis } from "./redis";
import { resolveConfig } from "./accountConfig";

export const QUEUE = {
  SCREEN: "screening",
  MANAGE: "management",
  MONITOR: "monitor",
  LEARN: "learning",
  ACTION: "actions",
} as const;

const defaultJobOptions = {
  removeOnComplete: 100,
  removeOnFail: 500,
  attempts: 1, // sengaja tanpa retry otomatis: aksi trading tidak boleh terulang diam-diam
};

const queues = new Map<string, Queue>();
export function getQueue(name: string): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: getRedis(), defaultJobOptions });
    queues.set(name, q);
  }
  return q;
}

const schedulerId = (kind: string, accountId: string) => `${kind}:${accountId}`;

/** Idempotent (upsertJobScheduler aman dipanggil berulang): sinkronkan jadwal sesuai config akun. */
export async function syncAccountSchedulers(account: { id: string; active: boolean; config: unknown }): Promise<void> {
  if (!account.active) return removeAccountSchedulers(account.id);
  const cfg = resolveConfig(account.config);
  const data = { accountId: account.id };
  await getQueue(QUEUE.SCREEN).upsertJobScheduler(schedulerId("screen", account.id), { every: cfg.schedule.screeningIntervalMin * 60_000 }, { name: "screen", data });
  await getQueue(QUEUE.MANAGE).upsertJobScheduler(schedulerId("manage", account.id), { every: cfg.schedule.managementIntervalMin * 60_000 }, { name: "manage", data });
  await getQueue(QUEUE.MONITOR).upsertJobScheduler(schedulerId("monitor", account.id), { every: cfg.schedule.monitorIntervalSec * 1000 }, { name: "monitor", data });
}

export async function removeAccountSchedulers(accountId: string): Promise<void> {
  await getQueue(QUEUE.SCREEN).removeJobScheduler(schedulerId("screen", accountId));
  await getQueue(QUEUE.MANAGE).removeJobScheduler(schedulerId("manage", accountId));
  await getQueue(QUEUE.MONITOR).removeJobScheduler(schedulerId("monitor", accountId));
}

export async function enqueueNow(queue: string, name: string, accountId: string, extra: Record<string, unknown> = {}): Promise<string | undefined> {
  const job = await getQueue(queue).add(name, { accountId, ...extra });
  return job.id;
}

export async function enqueueLearning(accountId: string): Promise<void> {
  // jobId tetap => dedupe: tidak menumpuk jika banyak posisi tutup berdekatan
  await getQueue(QUEUE.LEARN).add("evolve", { accountId }, { jobId: `evolve:${accountId}`, delay: 5_000 });
}

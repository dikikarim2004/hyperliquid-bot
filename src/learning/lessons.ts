import { db } from "../db";
import { resolveConfig, deepMerge } from "../accountConfig";
import { MIN_EVOLVE_POSITIONS, nudgeMax, nudgeMin } from "./evolve";
import { syncAccountSchedulers } from "../queues";

import { buildLessonText, classifyOutcome } from "./lessons-pure";
export type { Outcome } from "./lessons-pure";

export async function recordLessonForPosition(positionId: string): Promise<void> {
  const p: any = await db().position.findUnique({ where: { id: positionId } });
  if (!p || p.status !== "CLOSED" || p.realizedPnlPct == null) return;
  const outcome = classifyOutcome(p.realizedPnlPct, p.slPct);
  const hours = ((p.closedAt?.getTime() ?? Date.now()) - p.openedAt.getTime()) / 3600_000;
  await db().lesson.create({
    data: {
      accountId: p.accountId,
      role: outcome === "good" ? "SCREENER" : null,
      outcome,
      text: buildLessonText({ strategy: p.strategy, market: p.market, side: p.side, coin: p.coin, pnlPct: p.realizedPnlPct, reason: p.closeReason ?? "?", hours, signals: p.signals }),
      tags: [p.strategy, p.market, p.side, outcome, String(p.closeReason ?? "").split(" ")[0]],
      positionId: p.id,
    },
  });
}

export async function getLessonsForPrompt(accountId: string, role: "SCREENER" | "MANAGER" | "GENERAL", limit = 12): Promise<string[]> {
  const rows: any[] = await db().lesson.findMany({
    where: role === "GENERAL" ? { accountId } : { accountId, OR: [{ role: null }, { role }] },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return rows.map((r) => `[${r.outcome}] ${r.text}`);
}

/** Evolusi threshold screening berdasarkan posisi tertutup (per market). Mengembalikan daftar perubahan. */
export async function evolveThresholds(accountId: string): Promise<string[]> {
  const acc: any = await db().hlAccount.findUnique({ where: { id: accountId } });
  if (!acc) return [];
  const cfg = resolveConfig(acc.config);
  const closedAll: any[] = await db().position.findMany({
    where: { accountId, status: "CLOSED", realizedPnlPct: { not: null } },
    orderBy: { closedAt: "desc" },
    take: 50,
  });
  const closed = closedAll.filter((p) => p.signals && typeof p.signals === "object");
  const changes: string[] = [];
  const patch: any = { screening: { perp: {}, spot: {} } };
  const take = (market: string, key: string) => {
    const rows = closed.filter((p) => p.market === market && typeof p.signals?.[key] === "number");
    return {
      n: rows.length,
      win: rows.filter((p) => p.realizedPnlPct > 0).map((p) => p.signals[key] as number),
      lose: rows.filter((p) => p.realizedPnlPct <= 0).map((p) => p.signals[key] as number),
    };
  };
  const apply = (market: "PERP" | "SPOT", section: "perp" | "spot", sigKey: string, cfgKey: string, kind: "min" | "max") => {
    const d = take(market, sigKey);
    if (d.n < MIN_EVOLVE_POSITIONS) return;
    const cur = (cfg.screening as any)[section][cfgKey] as number;
    const next = kind === "min" ? nudgeMin(cur, d.win, d.lose) : nudgeMax(cur, d.win, d.lose);
    if (next !== cur) {
      patch.screening[section][cfgKey] = Math.round(next * 1000) / 1000;
      changes.push(`${section}.${cfgKey}: ${cur} -> ${patch.screening[section][cfgKey]}`);
    }
  };
  apply("PERP", "perp", "dayNtlVlm", "minDayNtlVlmUsd", "min");
  apply("PERP", "perp", "oiUsd", "minOpenInterestUsd", "min");
  apply("SPOT", "spot", "dayNtlVlm", "minDayNtlVlmUsd", "min");
  apply("SPOT", "spot", "spreadPct", "maxSpreadPct", "max");
  if (changes.length) {
    const merged = deepMerge(acc.config ?? {}, patch);
    const updated = await db().hlAccount.update({ where: { id: accountId }, data: { config: merged } });
    await db().lesson.create({ data: { accountId, role: null, outcome: "manual", text: `Evolusi threshold otomatis: ${changes.join("; ")}`, tags: ["evolve"] } });
    await syncAccountSchedulers(updated as any);
  }
  return changes;
}

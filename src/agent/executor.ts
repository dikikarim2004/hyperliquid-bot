// Dispatcher tool + pengaman (padanan tools/executor.js Meridian).
import { db } from "../db";
import { getAccountState } from "../hl/account";
import { getBook, getCandles, getFundingHistory, getMids, getPerpSnapshots, getSpotSnapshots } from "../hl/market";
import { screenPerps, screenSpot } from "../screening/screen";
import { summarize } from "../indicators";
import { closePosition, getFunds, openPosition, recordDecision, type AccountCtx } from "../trading";
import type { AgentRole } from "../types";

async function blacklistSet(accountId: string): Promise<Set<string>> {
  const rows: any[] = await db().blacklistEntry.findMany({ where: { accountId } });
  return new Set(rows.map((r) => r.coin));
}

export async function executeTool(ctx: AccountCtx, role: AgentRole, name: string, args: any): Promise<unknown> {
  const accountId = ctx.account.id;
  switch (name) {
    case "get_account_state": {
      const f = await getFunds(ctx);
      return { mode: ctx.live ? "live" : "dry-run", env: ctx.env, equityUsd: f.equityUsd, perpAvailableUsd: f.perpAvailableUsd, spotAvailableUsd: f.spotAvailableUsd, exchangePositions: f.state?.positions ?? [] };
    }
    case "get_open_positions": {
      const rows: any[] = await db().position.findMany({ where: { accountId, status: "OPEN" } });
      const mids = await getMids(ctx.env);
      return rows.map((p) => ({ id: p.id, market: p.market, coin: p.coin, side: p.side, strategy: p.strategy, entryPx: p.entryPx, size: p.size, notionalUsd: p.notionalUsd, leverage: p.leverage, slPct: p.slPct, markPx: mids[p.coin] ?? p.lastMarkPx, lastPnlPct: p.lastPnlPct, peakPnlPct: p.peakPnlPct, trailingActive: p.trailingActive, openedAt: p.openedAt, thesis: p.thesis, simulated: p.simulated }));
    }
    case "screen_perp_candidates": return screenPerps(ctx.env, ctx.cfg, await blacklistSet(accountId));
    case "screen_spot_candidates": return screenSpot(ctx.env, ctx.cfg, await blacklistSet(accountId));
    case "get_asset_detail": {
      const snap = args.market === "PERP"
        ? (await getPerpSnapshots(ctx.env)).find((s) => s.name === args.coin)
        : (await getSpotSnapshots(ctx.env)).find((s) => s.name === args.coin || s.baseName === args.coin);
      if (!snap) return { error: "aset tidak ditemukan" };
      const book = await getBook(ctx.env, snap.name);
      return { snapshot: snap, book };
    }
    case "get_indicators": {
      const snap = args.market === "PERP"
        ? (await getPerpSnapshots(ctx.env)).find((s) => s.name === args.coin)
        : (await getSpotSnapshots(ctx.env)).find((s) => s.name === args.coin || s.baseName === args.coin);
      if (!snap) return { error: "aset tidak ditemukan" };
      const interval = args.interval ?? "15m";
      const candles = await getCandles(ctx.env, snap.name, interval, 120);
      return { coin: snap.name, interval, indicators: summarize(candles), lastCandles: candles.slice(-8) };
    }
    case "get_funding_history": return getFundingHistory(ctx.env, args.coin, Math.min(Number(args.hours ?? 24), 72));
    case "get_recent_decisions": {
      const rows: any[] = await db().decision.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, take: Math.min(Number(args.limit ?? 10), 30) });
      return rows.map((r) => ({ at: r.createdAt, type: r.type, coin: r.coin, summary: r.summary, reason: r.reason }));
    }
    case "open_position":
      return openPosition(ctx, { market: args.market, coin: args.coin, side: args.side, strategy: args.strategy, leverage: args.leverage, stopLossPct: args.stop_loss_pct, thesis: args.thesis });
    case "close_position": {
      const pos = await db().position.findFirst({ where: { id: String(args.position_id), accountId } });
      if (!pos) return { ok: false, error: "posisi tidak ditemukan" };
      return closePosition(ctx, pos, `agent: ${args.reason}`);
    }
    case "hold_position": {
      const pos: any = await db().position.findFirst({ where: { id: String(args.position_id), accountId } });
      await recordDecision(accountId, { role, type: "STAY", coin: pos?.coin, summary: `tahan ${pos?.coin ?? args.position_id}`, reason: args.reason });
      return { ok: true };
    }
    case "skip_cycle":
      await recordDecision(accountId, { role, type: "SKIP", summary: args.summary, reason: args.reason });
      return { ok: true };
    case "add_to_blacklist":
      await db().blacklistEntry.upsert({ where: { accountId_coin: { accountId, coin: args.coin } }, update: { reason: args.reason }, create: { accountId, coin: args.coin, reason: args.reason } });
      return { ok: true };
    case "add_lesson":
      await db().lesson.create({ data: { accountId, role: role === "GENERAL" ? null : role, outcome: "manual", text: String(args.text).slice(0, 500), tags: ["manual"] } });
      return { ok: true };
    default:
      return { error: `tool tidak dikenal: ${name}` };
  }
}

// Inti eksekusi: buka/tutup posisi dengan semua pengaman, dan monitor deterministik.
// Padanan: tools/executor.js (WRITE_TOOLS + validateDeployPoolThresholds) dan state.js milik Meridian.
import { db } from "./db";
import { getEnv } from "./env";
import { decryptSecret } from "./crypto";
import { resolveConfig, type AccountConfig } from "./accountConfig";
import { getAccountState, sumFills, type AccountState } from "./hl/account";
import { getBook, getMids, getPerpSnapshots, getSpotSnapshots } from "./hl/market";
import { cancelOrder, placeIoc, placeStopLoss, setLeverage } from "./hl/trade";
import { computeNotional } from "./sizing";
import { formatSize } from "./hl/format";
import { evaluateExit, pnlPctOf, type ExitConfig } from "./rules/exits";
import { enqueueLearning } from "./queues";
import { computeLive, effectiveNotionalCap, isRealPosition } from "./rules/liveness";
import { recordLessonForPosition } from "./learning/lessons";
import { notify } from "./notify";
import { log, errMsg } from "./logger";
import type { HlEnv, MarketType, PositionSide } from "./types";

export interface AccountCtx {
  account: any;
  cfg: AccountConfig;
  env: HlEnv;
  live: boolean; // false => simulasi (paper): tidak ada order ke exchange
  agentKey: () => string;
}

export async function loadCtx(accountId: string): Promise<AccountCtx> {
  const account: any = await db().hlAccount.findUnique({ where: { id: accountId }, include: { user: true } });
  if (!account) throw new Error(`akun ${accountId} tidak ditemukan`);
  const env = account.env as HlEnv;
  const live = computeLive({
    dryRun: account.dryRun, agentVerified: account.agentVerified, env,
    allowMainnetLive: getEnv().ALLOW_MAINNET_LIVE, userMainnetAllowed: account.user?.mainnetAllowed === true,
  });
  return { account, cfg: resolveConfig(account.config), env, live, agentKey: () => decryptSecret(account.agentKeyEnc, getEnv().ENCRYPTION_KEY) };
}

export async function recordDecision(accountId: string, d: {
  role: string; type: string; coin?: string | null; summary: string; reason?: string; risks?: unknown; metrics?: unknown; rejected?: unknown;
}): Promise<void> {
  await db().decision.create({ data: { accountId, role: d.role, type: d.type, coin: d.coin ?? null, summary: d.summary, reason: d.reason, risks: d.risks as any, metrics: d.metrics as any, rejected: d.rejected as any } });
}

export interface Funds { equityUsd: number; perpAvailableUsd: number; spotAvailableUsd: number; state?: AccountState }

export async function getFunds(ctx: AccountCtx): Promise<Funds> {
  if (!ctx.live) {
    const open: any[] = await db().position.findMany({ where: { accountId: ctx.account.id, status: "OPEN" } });
    const used = open.reduce((a, p) => a + p.notionalUsd / (p.leverage ?? 1), 0);
    const closed: any[] = await db().position.findMany({ where: { accountId: ctx.account.id, status: "CLOSED", simulated: true } });
    const realized = closed.reduce((a, p) => a + (p.realizedPnlUsd ?? 0), 0);
    const eq = ctx.cfg.risk.paperEquityUsd + realized;
    const avail = Math.max(0, eq - used);
    return { equityUsd: eq, perpAvailableUsd: avail, spotAvailableUsd: avail };
  }
  const st = await getAccountState(ctx.env, ctx.account.masterAddress);
  return { equityUsd: st.perpEquityUsd + (st.mode === "unifiedAccount" || st.mode === "portfolioMargin" ? 0 : st.spotUsdcAvailableUsd), perpAvailableUsd: st.perpAvailableUsd, spotAvailableUsd: st.spotUsdcAvailableUsd, state: st };
}

async function realizedToday(accountId: string): Promise<number> {
  const start = new Date(); start.setUTCHours(0, 0, 0, 0);
  const rows: any[] = await db().position.findMany({ where: { accountId, status: "CLOSED", closedAt: { gte: start } } });
  return rows.reduce((a, p) => a + (p.realizedPnlUsd ?? 0), 0);
}

export interface OpenArgs {
  market: MarketType; coin: string; side: PositionSide; leverage?: number; strategy: string; thesis?: string; stopLossPct?: number;
}

export async function openPosition(ctx: AccountCtx, a: OpenArgs): Promise<Record<string, unknown>> {
  const { cfg, env, account } = ctx;
  const block = async (reason: string) => {
    await recordDecision(account.id, { role: "SCREENER", type: "BLOCKED", coin: a.coin, summary: `open ${a.side} ${a.coin} ditolak`, reason });
    return { ok: false, blocked: reason };
  };
  if (!account.active) return block("akun tidak aktif");
  if (a.market === "PERP" && !cfg.markets.perp) return block("market perp dinonaktifkan");
  if (a.market === "SPOT" && !cfg.markets.spot) return block("market spot dinonaktifkan");
  if (!(cfg.strategies as string[]).includes(a.strategy)) return block(`strategi ${a.strategy} tidak diaktifkan`);
  if (a.market === "SPOT" && a.side === "SHORT") return block("spot tidak bisa short");
  if (a.market === "SPOT" && a.strategy !== "spot_longtail_momentum") return block("strategi tidak cocok dengan market spot");
  if (a.market === "PERP" && a.strategy === "spot_longtail_momentum") return block("strategi tidak cocok dengan market perp");
  if (a.strategy === "perp_memecoin_momentum" && !cfg.screening.memePerpWatchlist.map((s) => s.toUpperCase()).includes(a.coin.toUpperCase())) return block("koin tidak ada di memePerpWatchlist");

  if (await db().blacklistEntry.findUnique({ where: { accountId_coin: { accountId: account.id, coin: a.coin } } })) return block("koin di blacklist");
  const open: any[] = await db().position.findMany({ where: { accountId: account.id, status: "OPEN" } });
  if (open.length >= cfg.risk.maxOpenPositions) return block("maxOpenPositions tercapai");
  if (open.some((p) => p.coin === a.coin)) return block("sudah ada posisi pada koin ini");
  const cd = new Date(Date.now() - cfg.risk.cooldownMinutes * 60_000);
  if (await db().position.findFirst({ where: { accountId: account.id, coin: a.coin, status: "CLOSED", closedAt: { gte: cd } } })) return block("cooldown koin masih berjalan");

  const funds = await getFunds(ctx);
  const loss = await realizedToday(account.id);
  if (loss < 0 && (-loss / funds.equityUsd) * 100 >= cfg.risk.maxDailyLossPct) return block("batas rugi harian tercapai (circuit breaker)");

  // --- data segar + validasi ulang threshold (analog fetchFreshPoolDetail) ---
  let assetId: number, szDecimals: number, refCoin: string, maxLev = 1, isolatedOnly = false, displayName: string | undefined;
  const signals: Record<string, number> = {};
  if (a.market === "PERP") {
    const s = (await getPerpSnapshots(env, true)).find((x) => x.name === a.coin);
    if (!s) return block("koin perp tidak ditemukan");
    const f = cfg.screening.perp;
    if (s.isDelisted) return block("aset delisted");
    if (s.dayNtlVlm < f.minDayNtlVlmUsd) return block("volume 24h di bawah threshold");
    if (s.oiUsd < f.minOpenInterestUsd) return block("open interest di bawah threshold");
    if (Math.abs(s.fundingPerHour) > f.maxAbsFundingPerHour) return block("funding di luar batas");
    ({ assetId, szDecimals, maxLeverage: maxLev, isolatedOnly } = s); refCoin = s.name;
    Object.assign(signals, { dayNtlVlm: s.dayNtlVlm, oiUsd: s.oiUsd, change24hPct: s.change24hPct, fundingPerHour: s.fundingPerHour });
  } else {
    const s = (await getSpotSnapshots(env, true)).find((x) => x.name === a.coin || x.baseName === a.coin);
    if (!s) return block("pair spot tidak ditemukan");
    const f = cfg.screening.spot;
    if (f.universe === "longtail" && s.isCanonical) return block("pair canonical di luar universe 'longtail'");
    if (f.universe === "canonical" && !s.isCanonical) return block("pair non-canonical di luar universe 'canonical'");
    if (s.dayNtlVlm < f.minDayNtlVlmUsd) return block("volume 24h di bawah threshold");
    ({ assetId, szDecimals } = s); refCoin = s.name; displayName = s.baseName;
    Object.assign(signals, { dayNtlVlm: s.dayNtlVlm, change24hPct: s.change24hPct });
  }
  const book = await getBook(env, refCoin);
  if (!book) return block("order book kosong");
  const spreadLimit = a.market === "SPOT" ? cfg.screening.spot.maxSpreadPct : cfg.risk.maxSpreadPct;
  if (book.spreadPct > spreadLimit) return block(`spread ${book.spreadPct.toFixed(2)}% melebihi batas`);
  signals.spreadPct = book.spreadPct;
  const refPx = book.mid;

  const leverage = a.market === "SPOT" ? 1 : Math.max(1, Math.min(a.leverage ?? cfg.risk.maxLeverage, cfg.risk.maxLeverage, maxLev));
  const slPct = Math.min(a.stopLossPct ?? cfg.exits.stopLossPct, cfg.exits.stopLossPct); // agen hanya boleh memperketat
  const sizing = computeNotional({
    equityUsd: funds.equityUsd,
    availableUsd: a.market === "PERP" ? funds.perpAvailableUsd : funds.spotAvailableUsd,
    riskPerTradePct: cfg.risk.riskPerTradePct, slPct, leverage,
    maxPositionNotionalUsd: effectiveNotionalCap(env, cfg.risk.maxPositionNotionalUsd, getEnv().MAINNET_NOTIONAL_CAP_USD),
    minOrderNotionalUsd: cfg.risk.minOrderNotionalUsd,
  });
  if (sizing.notionalUsd <= 0) return block(`sizing: ${sizing.reason}`);
  let sizeStr: string;
  try { sizeStr = formatSize(sizing.notionalUsd / refPx, szDecimals); } catch (e) { return block(errMsg(e)); }
  const size = Number(sizeStr);
  if (size * refPx < cfg.risk.minOrderNotionalUsd) return block("notional setelah pembulatan di bawah minimum");

  const isBuy = a.side === "LONG";
  let entryPx = refPx, filledSz = size, slOid: string | null = null;
  const marginMode = a.market === "PERP" ? (isolatedOnly ? "isolated" : cfg.risk.marginMode) : null;

  if (ctx.live) {
    const key = ctx.agentKey();
    if (a.market === "PERP") await setLeverage(env, key, assetId, marginMode === "cross", leverage);
    const fill = await placeIoc({ env, agentKey: key, market: a.market, assetId, szDecimals, isBuy, size, refPx, slippagePct: cfg.risk.maxSlippagePct, reduceOnly: false });
    entryPx = fill.avgPx; filledSz = fill.totalSz;
    if (a.market === "PERP") {
      const trigger = isBuy ? entryPx * (1 - slPct / 100) : entryPx * (1 + slPct / 100);
      try {
        slOid = await placeStopLoss({ env, agentKey: key, assetId, szDecimals, closeIsBuy: !isBuy, size: filledSz, triggerPx: trigger });
      } catch (e) {
        // Perp berleverage tanpa SL di exchange tidak dibiarkan: tutup segera.
        log.error("SL gagal dipasang, menutup posisi", { error: errMsg(e) });
        await placeIoc({ env, agentKey: key, market: a.market, assetId, szDecimals, isBuy: !isBuy, size: filledSz, refPx: entryPx, slippagePct: cfg.risk.maxSlippagePct * 2, reduceOnly: true }).catch(() => {});
        return block(`SL exchange gagal dipasang, posisi ditutup: ${errMsg(e)}`);
      }
    }
  }
  const slPx = isBuy ? entryPx * (1 - slPct / 100) : entryPx * (1 + slPct / 100);
  const pos: any = await db().position.create({
    data: {
      accountId: account.id, market: a.market, coin: refCoin, displayName, assetId, side: a.side, strategy: a.strategy,
      simulated: !ctx.live, leverage: a.market === "PERP" ? leverage : null, marginMode, entryPx, size: filledSz,
      notionalUsd: entryPx * filledSz, slPct, slPx, slOid, thesis: a.thesis, signals: signals as any,
    },
  });
  await recordDecision(account.id, { role: "SCREENER", type: "OPEN", coin: refCoin, summary: `${a.side} ${a.market} ${refCoin} @ ${entryPx} (${a.strategy})`, reason: a.thesis, metrics: { signals, notionalUsd: pos.notionalUsd, leverage, slPct, simulated: !ctx.live } });
  await notify(account.telegramChatId, `[${env}${ctx.live ? "" : " DRY"}] OPEN ${a.side} ${a.market} ${refCoin}\nharga ${entryPx} | size ${filledSz} | notional $${pos.notionalUsd.toFixed(2)} | SL ${slPct}%\n${a.thesis ?? ""}`);
  return { ok: true, positionId: pos.id, coin: refCoin, entryPx, size: filledSz, notionalUsd: pos.notionalUsd, leverage, slPct, simulated: !ctx.live };
}

async function finalizeClose(ctx: AccountCtx, pos: any, reason: string, exitPx: number, pnlUsd: number, fees: number): Promise<Record<string, unknown>> {
  const pct = pos.notionalUsd > 0 ? (pnlUsd / pos.notionalUsd) * 100 : 0;
  await db().position.update({ where: { id: pos.id }, data: { status: "CLOSED", closedAt: new Date(), closeReason: reason, exitPx, realizedPnlUsd: pnlUsd, realizedPnlPct: pct, feesUsd: fees } });
  await recordDecision(ctx.account.id, { role: "MONITOR", type: "CLOSE", coin: pos.coin, summary: `tutup ${pos.side} ${pos.coin}: ${reason}`, metrics: { exitPx, pnlUsd, pnlPct: pct, fees } });
  await recordLessonForPosition(pos.id);
  await enqueueLearning(ctx.account.id);
  await notify(ctx.account.telegramChatId, `[${ctx.env}${pos.simulated ? " DRY" : ""}] CLOSE ${pos.side} ${pos.coin}\n${reason}\nPnL $${pnlUsd.toFixed(2)} (${pct.toFixed(2)}% notional)`);
  return { ok: true, positionId: pos.id, exitPx, pnlUsd, pnlPct: pct, reason };
}

export async function closePosition(ctx: AccountCtx, pos: any, reason: string): Promise<Record<string, unknown>> {
  if (pos.status !== "OPEN") return { ok: false, error: "posisi sudah tertutup" };
  const mids = await getMids(ctx.env);
  const mark = mids[pos.coin] ?? pos.lastMarkPx ?? pos.entryPx;
  // Posisi nyata selalu lewat exchange walau akun sedang dry-run/tidak terverifikasi/mainnet dimatikan:
  // kegagalan dilaporkan (bukan disimulasikan) agar DB tidak menyatakan "tertutup" saat exchange masih terbuka.
  if (!isRealPosition(pos)) {
    const dir = pos.side === "LONG" ? 1 : -1;
    const fees = pos.notionalUsd * (ctx.cfg.risk.simFeePctPerSide / 100) * 2;
    return finalizeClose(ctx, pos, reason, mark, dir * (mark - pos.entryPx) * pos.size - fees, fees);
  }
  const key = ctx.agentKey();
  if (pos.slOid) await cancelOrder(ctx.env, key, pos.assetId, pos.slOid).catch((e) => log.warn("cancel SL gagal", { error: errMsg(e) }));
  const st = await getAccountState(ctx.env, ctx.account.masterAddress);
  let size = 0, isBuy = false, szDecimals = 0;
  if (pos.market === "PERP") {
    const p = st.positions.find((x) => x.coin === pos.coin);
    szDecimals = ((await getPerpSnapshots(ctx.env)).find((x) => x.name === pos.coin)?.szDecimals) ?? 0;
    if (p && p.szi !== 0) { size = Math.abs(p.szi); isBuy = p.szi < 0; }
  } else {
    const snap = (await getSpotSnapshots(ctx.env)).find((x) => x.name === pos.coin);
    szDecimals = snap?.szDecimals ?? 0;
    const bal = st.spotBalances.find((b) => b.coin === pos.displayName);
    size = bal ? Math.max(0, bal.total - bal.hold) : 0;
    isBuy = false;
  }
  let exitPx = mark;
  if (size > 0) {
    try {
      const fill = await placeIoc({ env: ctx.env, agentKey: key, market: pos.market, assetId: pos.assetId, szDecimals, isBuy, size, refPx: mark, slippagePct: ctx.cfg.risk.maxSlippagePct * 2, reduceOnly: pos.market === "PERP" });
      exitPx = fill.avgPx;
    } catch (e) {
      await recordDecision(ctx.account.id, { role: "MONITOR", type: "BLOCKED", coin: pos.coin, summary: "gagal menutup posisi", reason: errMsg(e) });
      await notify(ctx.account.telegramChatId, `[${ctx.env}] GAGAL menutup ${pos.coin}: ${errMsg(e)}`);
      return { ok: false, error: errMsg(e) };
    }
  }
  const f = await sumFills(ctx.env, ctx.account.masterAddress, pos.coin, pos.openedAt.getTime());
  return finalizeClose(ctx, pos, reason, exitPx, f.closedPnl - f.fees, f.fees);
}

/** Siklus monitor deterministik (tanpa LLM): update PnL/peak, rekonsiliasi dengan exchange, jalankan exit rules. */
export async function monitorAccount(ctx: AccountCtx): Promise<string> {
  const open: any[] = await db().position.findMany({ where: { accountId: ctx.account.id, status: "OPEN" } });
  if (open.length === 0) return "tidak ada posisi";
  const mids = await getMids(ctx.env);
  const perp = open.some((p) => p.market === "PERP") ? await getPerpSnapshots(ctx.env) : [];
  const hasReal = open.some(isRealPosition);
  const state = ctx.live || hasReal ? await getAccountState(ctx.env, ctx.account.masterAddress) : null;
  const exitCfg: ExitConfig = ctx.cfg.exits;
  let closed = 0;
  for (const pos of open) {
    // rekonsiliasi (analog syncOpenPositions): posisi live yang sudah hilang di exchange
    if (state && !pos.simulated) {
      const gone = pos.market === "PERP"
        ? !state.positions.some((p) => p.coin === pos.coin && p.szi !== 0)
        : (state.spotBalances.find((b) => b.coin === pos.displayName)?.total ?? 0) < pos.size * 0.05;
      if (gone) {
        const f = await sumFills(ctx.env, ctx.account.masterAddress, pos.coin, pos.openedAt.getTime());
        await finalizeClose(ctx, pos, "closed_on_exchange (SL trigger/likuidasi/manual)", mids[pos.coin] ?? pos.entryPx, f.closedPnl - f.fees, f.fees);
        closed++;
        continue;
      }
    }
    const mark = mids[pos.coin];
    if (!mark) continue;
    const liq = state?.positions.find((p) => p.coin === pos.coin)?.liquidationPx ?? null;
    const funding = perp.find((s) => s.name === pos.coin)?.fundingPerHour ?? null;
    const d = evaluateExit({ side: pos.side, entryPx: pos.entryPx, openedAtMs: pos.openedAt.getTime(), slPct: pos.slPct, peakPnlPct: pos.peakPnlPct, pendingPeakPnlPct: pos.pendingPeakPnlPct, trailingActive: pos.trailingActive }, exitCfg, { markPx: mark, nowMs: Date.now(), liqPx: liq, fundingPerHour: pos.market === "PERP" ? funding : null });
    await db().position.update({ where: { id: pos.id }, data: { lastMarkPx: mark, lastPnlPct: d.pnlPct, peakPnlPct: d.next.peakPnlPct, pendingPeakPnlPct: d.next.pendingPeakPnlPct, trailingActive: d.next.trailingActive } });
    if (d.action === "CLOSE") { await closePosition(ctx, pos, d.reason ?? "rule"); closed++; }
  }
  return `${open.length} posisi dipantau, ${closed} ditutup`;
}

export { pnlPctOf };

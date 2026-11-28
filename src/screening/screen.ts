// Screening deterministik (analog pool screening Meridian): kode menyaring & mengurutkan kandidat,
// LLM hanya memilih/menolak di antara kandidat yang sudah lolos filter.
import { getPerpSnapshots, getSpotSnapshots } from "../hl/market";
import type { AccountConfig } from "../accountConfig";
import type { HlEnv } from "../types";

export interface PerpCandidate {
  market: "PERP";
  coin: string;
  markPx: number;
  change24hPct: number;
  dayNtlVlmUsd: number;
  oiUsd: number;
  fundingPerHour: number;
  maxLeverage: number;
  isolatedOnly: boolean;
  isMemeWatchlist: boolean;
  score: number;
}

export interface SpotCandidate {
  market: "SPOT";
  coin: string; // nama pair universe (untuk l2Book/candle/order)
  baseName: string;
  markPx: number;
  change24hPct: number;
  dayNtlVlmUsd: number;
  isCanonical: boolean;
  score: number;
}

export async function screenPerps(env: HlEnv, cfg: AccountConfig, blacklist: Set<string>, fresh = false): Promise<PerpCandidate[]> {
  const f = cfg.screening.perp;
  const meme = new Set(cfg.screening.memePerpWatchlist.map((s) => s.toUpperCase()));
  const snaps = await getPerpSnapshots(env, fresh);
  return snaps
    .filter((s) => !s.isDelisted && !blacklist.has(s.name))
    .filter((s) => s.dayNtlVlm >= f.minDayNtlVlmUsd && s.oiUsd >= f.minOpenInterestUsd)
    .filter((s) => Math.abs(s.fundingPerHour) <= f.maxAbsFundingPerHour)
    .filter((s) => Math.abs(s.change24hPct) >= f.minAbs24hChangePct)
    .map((s): PerpCandidate => ({
      market: "PERP",
      coin: s.name,
      markPx: s.markPx,
      change24hPct: round(s.change24hPct, 2),
      dayNtlVlmUsd: Math.round(s.dayNtlVlm),
      oiUsd: Math.round(s.oiUsd),
      fundingPerHour: s.fundingPerHour,
      maxLeverage: s.maxLeverage,
      isolatedOnly: s.isolatedOnly,
      isMemeWatchlist: meme.has(s.name.toUpperCase()),
      // skor sederhana: pergerakan absolut dibobot log volume (heuristik, bukan klaim prediktif)
      score: round(Math.abs(s.change24hPct) * Math.log10(Math.max(s.dayNtlVlm, 1)), 2),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, f.topN);
}

export async function screenSpot(env: HlEnv, cfg: AccountConfig, blacklist: Set<string>, fresh = false): Promise<SpotCandidate[]> {
  const f = cfg.screening.spot;
  const snaps = await getSpotSnapshots(env, fresh);
  return snaps
    .filter((s) => !blacklist.has(s.name) && !blacklist.has(s.baseName))
    .filter((s) => (f.universe === "all" ? true : f.universe === "canonical" ? s.isCanonical : !s.isCanonical))
    .filter((s) => s.dayNtlVlm >= f.minDayNtlVlmUsd)
    .filter((s) => Math.abs(s.change24hPct) >= f.minAbs24hChangePct)
    .map((s): SpotCandidate => ({
      market: "SPOT",
      coin: s.name,
      baseName: s.baseName,
      markPx: s.markPx,
      change24hPct: round(s.change24hPct, 2),
      dayNtlVlmUsd: Math.round(s.dayNtlVlm),
      isCanonical: s.isCanonical,
      score: round(Math.abs(s.change24hPct) * Math.log10(Math.max(s.dayNtlVlm, 1)), 2),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, f.topN);
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

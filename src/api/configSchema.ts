import { z } from "zod";

const n = (min: number, max: number) => z.number().min(min).max(max);
const strategy = z.enum(["perp_trend_momentum", "perp_funding_contrarian", "perp_memecoin_momentum", "spot_longtail_momentum"]);

// Skema PATCH: semua opsional; hasil digabung (deep merge) dengan default oleh resolveConfig.
export const ConfigPatchSchema = z.object({
  markets: z.object({ perp: z.boolean(), spot: z.boolean() }).partial(),
  strategies: z.array(strategy).min(1),
  risk: z.object({
    maxOpenPositions: z.number().int().min(1).max(20),
    riskPerTradePct: n(0.05, 5),
    maxPositionNotionalUsd: n(10, 1_000_000),
    maxLeverage: z.number().int().min(1).max(50),
    marginMode: z.enum(["isolated", "cross"]),
    maxDailyLossPct: n(0.5, 50),
    cooldownMinutes: z.number().int().min(0).max(10_000),
    minOrderNotionalUsd: n(10, 10_000),
    maxSlippagePct: n(0.05, 5),
    maxSpreadPct: n(0.01, 5),
    paperEquityUsd: n(10, 10_000_000),
    simFeePctPerSide: n(0, 1),
  }).partial(),
  exits: z.object({
    stopLossPct: n(0.2, 50),
    takeProfitPct: n(0, 500),
    trailing: z.object({ enabled: z.boolean(), triggerPct: n(0.1, 100), dropPct: n(0.1, 50) }).partial(),
    maxHoldHours: n(0, 720),
    minLiqDistancePct: n(0, 50),
    maxAdverseFundingPerHour: n(0, 0.005),
  }).partial(),
  screening: z.object({
    perp: z.object({ minDayNtlVlmUsd: n(0, 1e12), minOpenInterestUsd: n(0, 1e12), maxAbsFundingPerHour: n(0, 0.005), minAbs24hChangePct: n(0, 100), topN: z.number().int().min(1).max(30) }).partial(),
    spot: z.object({ universe: z.enum(["longtail", "canonical", "all"]), minDayNtlVlmUsd: n(0, 1e12), maxSpreadPct: n(0.01, 20), minAbs24hChangePct: n(0, 100), topN: z.number().int().min(1).max(30) }).partial(),
    memePerpWatchlist: z.array(z.string().min(1).max(40)).max(50),
  }).partial(),
  schedule: z.object({
    screeningIntervalMin: z.number().int().min(5).max(1440),
    managementIntervalMin: z.number().int().min(2).max(1440),
    monitorIntervalSec: z.number().int().min(30).max(3600),
  }).partial(),
  models: z.object({ screening: z.string().max(100), management: z.string().max(100), general: z.string().max(100) }).partial(),
  agent: z.object({ maxSteps: z.number().int().min(3).max(25) }).partial(),
}).partial().strict();

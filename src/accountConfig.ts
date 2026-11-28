// Konfigurasi per akun (analog user-config.json milik Meridian, tetapi disimpan di database per akun).
// Semua angka default di bawah adalah PLACEHOLDER konservatif untuk testnet, bukan rekomendasi trading.
export type StrategyId =
  | "perp_trend_momentum"
  | "perp_funding_contrarian"
  | "perp_memecoin_momentum"
  | "spot_longtail_momentum";

export interface AccountConfig {
  markets: { perp: boolean; spot: boolean };
  strategies: StrategyId[];
  risk: {
    maxOpenPositions: number;
    riskPerTradePct: number;
    maxPositionNotionalUsd: number;
    maxLeverage: number;
    marginMode: "isolated" | "cross";
    maxDailyLossPct: number;
    cooldownMinutes: number;
    minOrderNotionalUsd: number;
    maxSlippagePct: number;
    maxSpreadPct: number;
    paperEquityUsd: number; // dipakai saat dryRun
    simFeePctPerSide: number; // dipakai saat dryRun
  };
  exits: {
    stopLossPct: number;
    takeProfitPct: number;
    trailing: { enabled: boolean; triggerPct: number; dropPct: number };
    maxHoldHours: number;
    minLiqDistancePct: number;
    maxAdverseFundingPerHour: number;
  };
  screening: {
    perp: {
      minDayNtlVlmUsd: number;
      minOpenInterestUsd: number;
      maxAbsFundingPerHour: number;
      minAbs24hChangePct: number;
      topN: number;
    };
    spot: {
      universe: "longtail" | "canonical" | "all";
      minDayNtlVlmUsd: number;
      maxSpreadPct: number;
      minAbs24hChangePct: number;
      topN: number;
    };
    memePerpWatchlist: string[]; // daftar koin perp yang user anggap memecoin (tidak ditebak otomatis)
  };
  schedule: { screeningIntervalMin: number; managementIntervalMin: number; monitorIntervalSec: number };
  models: { screening?: string; management?: string; general?: string };
  agent: { maxSteps: number };
}

export const DEFAULT_CONFIG: AccountConfig = {
  markets: { perp: true, spot: true },
  strategies: ["perp_trend_momentum", "perp_funding_contrarian", "perp_memecoin_momentum", "spot_longtail_momentum"],
  risk: {
    maxOpenPositions: 3,
    riskPerTradePct: 1,
    maxPositionNotionalUsd: 200,
    maxLeverage: 3,
    marginMode: "isolated",
    maxDailyLossPct: 5,
    cooldownMinutes: 60,
    minOrderNotionalUsd: 11, // docs Hyperliquid menampilkan error "minimum value of $10"; 11 = buffer
    maxSlippagePct: 0.5,
    maxSpreadPct: 0.3,
    paperEquityUsd: 1000,
    simFeePctPerSide: 0.045,
  },
  exits: {
    stopLossPct: 3,
    takeProfitPct: 8,
    trailing: { enabled: true, triggerPct: 3, dropPct: 1.5 },
    maxHoldHours: 24,
    minLiqDistancePct: 4,
    maxAdverseFundingPerHour: 0.0005,
  },
  screening: {
    perp: { minDayNtlVlmUsd: 5_000_000, minOpenInterestUsd: 2_000_000, maxAbsFundingPerHour: 0.0005, minAbs24hChangePct: 1.5, topN: 10 },
    spot: { universe: "longtail", minDayNtlVlmUsd: 50_000, maxSpreadPct: 1.0, minAbs24hChangePct: 3, topN: 10 },
    memePerpWatchlist: [],
  },
  schedule: { screeningIntervalMin: 30, managementIntervalMin: 10, monitorIntervalSec: 60 },
  models: {},
  agent: { maxSteps: 12 },
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : (patch as T));
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isObj(out[k]) && isObj(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

export function resolveConfig(stored: unknown): AccountConfig {
  return deepMerge(DEFAULT_CONFIG, stored ?? {});
}

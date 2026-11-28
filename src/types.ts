export type HlEnv = "TESTNET" | "MAINNET";
export type MarketType = "PERP" | "SPOT";
export type PositionSide = "LONG" | "SHORT";
export type AgentRole = "SCREENER" | "MANAGER" | "GENERAL";

export interface Candle {
  t: number; // waktu buka (ms)
  o: number;
  h: number;
  l: number;
  c: number;
  v: number; // volume dalam koin dasar
}

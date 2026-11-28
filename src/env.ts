import dotenv from "dotenv";
dotenv.config({ quiet: true });

export interface Env {
  DATABASE_URL: string;
  REDIS_URL: string;
  JWT_SECRET: string;
  ENCRYPTION_KEY: string;
  LLM_BASE_URL: string;
  LLM_API_KEY: string;
  LLM_MODEL: string;
  LLM_FALLBACK_MODEL?: string;
  API_HOST: string;
  API_PORT: number;
  ALLOW_MAINNET_LIVE: boolean;
  TELEGRAM_BOT_TOKEN?: string;
  HL_IP_WEIGHT_BUDGET: number;
  WORKER_CONCURRENCY: number;
}

let cached: Env | null = null;

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Environment variable ${name} wajib diisi (lihat .env.example)`);
  return v;
}

export function getEnv(): Env {
  if (cached) return cached;
  const JWT_SECRET = need("JWT_SECRET");
  if (JWT_SECRET.length < 32) throw new Error("JWT_SECRET minimal 32 karakter");
  const ENCRYPTION_KEY = need("ENCRYPTION_KEY");
  if (!/^[0-9a-fA-F]{64}$/.test(ENCRYPTION_KEY)) throw new Error("ENCRYPTION_KEY harus 64 karakter hex (jalankan: npm run gen-key)");
  cached = {
    DATABASE_URL: need("DATABASE_URL"),
    REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
    JWT_SECRET,
    ENCRYPTION_KEY,
    LLM_BASE_URL: process.env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1",
    LLM_API_KEY: need("LLM_API_KEY"),
    LLM_MODEL: need("LLM_MODEL"),
    LLM_FALLBACK_MODEL: process.env.LLM_FALLBACK_MODEL || undefined,
    API_HOST: process.env.API_HOST ?? "127.0.0.1",
    API_PORT: Number(process.env.API_PORT ?? 3000),
    ALLOW_MAINNET_LIVE: process.env.ALLOW_MAINNET_LIVE === "true",
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || undefined,
    HL_IP_WEIGHT_BUDGET: Number(process.env.HL_IP_WEIGHT_BUDGET ?? 1000),
    WORKER_CONCURRENCY: Number(process.env.WORKER_CONCURRENCY ?? 5),
  };
  return cached;
}

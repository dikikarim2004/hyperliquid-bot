# Meridian-HL

Agen trading otonom berbasis LLM untuk **Hyperliquid** (futures/perp, spot, token long-tail), versi multi-user dari
[yunus-0x/meridian](https://github.com/yunus-0x/meridian). Stack: TypeScript, Fastify, Prisma 7 + PostgreSQL, Redis + BullMQ,
SDK `@nktkas/hyperliquid`. Pilihan environment **testnet / mainnet** per user.

**Mulai dari sini:** [`docs/IMPLEMENTASI.md`](docs/IMPLEMENTASI.md) (bahasa Indonesia, langkah WSL + VS Code).

```bash
npm install && cp .env.example .env     # isi ENCRYPTION_KEY (npm run gen-key), JWT_SECRET, LLM_API_KEY, LLM_MODEL
npm run prisma:generate && npm run prisma:migrate -- --name init
npm test && npm run typecheck
HL_ENV=TESTNET npm run smoke:hl
npm run dev:api      # terminal 1
npm run dev:worker   # terminal 2
```

Bukan saran keuangan. Default dry-run. Baca bagian "Status verifikasi" dan "Hal yang BELUM terverifikasi" di dokumen sebelum live.

## Bot Telegram
Lihat `docs/TELEGRAM.md` (multiuser, testnet & mainnet, allowlist mainnet).

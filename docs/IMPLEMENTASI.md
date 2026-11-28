# Meridian-HL — Panduan Implementasi (WSL + VS Code)

Versi Hyperliquid dari [yunus-0x/meridian](https://github.com/yunus-0x/meridian): agen trading otonom berbasis LLM,
**multi-user**, dengan **Prisma + PostgreSQL**, antrian **Redis + BullMQ**, dan pilihan environment **testnet / mainnet** per user.

> **Peringatan.** Perangkat lunak ini mengeksekusi order sungguhan jika mode live aktif. Mulai selalu dari **dry-run**,
> lalu **testnet**. Bukan saran keuangan. Semua angka default adalah placeholder konservatif, bukan rekomendasi trading.

---

## 1. Status verifikasi (baca dulu)

| Sudah diverifikasi di lingkungan pembuatan | BELUM bisa diverifikasi di sana (wajib Anda uji) |
|---|---|
| Sintaks seluruh 43 file TypeScript | `npm install`, `npm run typecheck` (dependensi tidak bisa dipasang offline) |
| 40 unit test logika murni lulus (format harga/size sesuai aturan tick docs, sizing risiko, exit rules, indikator, enkripsi AES-GCM, evolusi threshold, merge config) | Koneksi nyata ke PostgreSQL, Redis, Hyperliquid, dan LLM |
| Fakta API Hyperliquid dibaca dari docs resmi (lihat §12) | Nama method/bentuk respons SDK `@nktkas/hyperliquid` (lihat §13, jalankan `npm run smoke:hl`) |

Artinya: **logika inti teruji, integrasi eksternal belum pernah dijalankan.** Urutan aman ada di §6.

**Catatan riset Meridian.** README, `package.json`, dan struktur repo dibaca langsung dari GitHub. Detail internal
(agent loop, executor, aturan exit, lessons) dibaca dari dokumentasi DeepWiki yang diturunkan dari kode (file `.js` mentah tidak
bisa dibuka lewat alat yang tersedia). Perilaku yang dipetakan ke versi ini adalah perilaku yang **dideskripsikan** di sana.

---

## 2. Pemetaan Meridian → Meridian-HL

| Meridian (Solana / Meteora DLMM) | Meridian-HL (Hyperliquid) |
|---|---|
| Standalone, 1 wallet di `.env` | Multi-user: `User` → `HlAccount` (1 per env: TESTNET/MAINNET), config per akun di DB |
| `user-config.json`, `state.json`, `lessons.json`, `decision-log.json` | Tabel Prisma: `HlAccount.config`, `Position`, `Lesson`, `Decision` |
| `node-cron` (screening 30 mnt, management 10 mnt) | BullMQ Job Scheduler per akun (`upsertJobScheduler`): screening, management, + monitor deterministik |
| Satu proses, satu wallet | Worker BullMQ konkuren + lock Redis per akun (tidak ada siklus tumpang tindih) |
| Screening kolam DLMM (fee/TVL, organic score, holders) | Screening perp & spot (volume 24h, open interest, funding, spread, perubahan 24h) |
| Role SCREENER / MANAGER / GENERAL dengan tool terbatas | Sama; GENERAL sengaja **read-only** di versi multi-user |
| `ONCE_PER_SESSION` guard | Sama (`open_position`, `skip_cycle`, dan `close_position` per posisi) |
| `validateDeployPoolThresholds` dengan data segar | `openPosition()` mengambil snapshot segar + order book lalu memvalidasi ulang semua threshold |
| Stop loss, trailing TP (konfirmasi peak), OOR timeout | Stop loss, hard TP, trailing TP dengan konfirmasi peak 2 pembacaan, max hold, jarak likuidasi, funding merugikan |
| `syncOpenPositions` (rekonsiliasi on-chain) | `monitorAccount()` merekonsiliasi posisi DB vs exchange |
| `lessons.js` (lesson + evolusi threshold maks 20%) | `learning/` (lesson otomatis + evolusi threshold maks 20%/langkah, min 5 posisi) |
| Telegram (notifikasi + chat) | Telegram notifikasi per user (kirim saja; tanpa perintah masuk) |
| HiveMind, Discord listener, Jupiter swap, Claude Code slash commands, `self_update` | **Tidak diimplementasi** (tidak relevan / berisiko di setting multi-user) |
| DRY_RUN global | `dryRun` per akun + simulasi posisi (paper) yang dikelola penuh |

---

## 3. Arsitektur

```
 Client / curl ──► API (Fastify, JWT)
                      │  validasi (zod), enkripsi kunci (AES-256-GCM)
                      ▼
 PostgreSQL ◄── Prisma ──┐          Redis ◄── BullMQ Queues:
 User, HlAccount,        │            screening | management | monitor | learning | actions
 Position, Decision,     │                         │
 Lesson, Blacklist,      │                         ▼
 CycleRun                │               Worker(s) ── lock Redis per akun
                         │                  │
                         │     ┌────────────┼──────────────────────────┐
                         │     ▼            ▼                          ▼
                         │  SCREENER     MANAGER                    MONITOR (tanpa LLM)
                         │  (ReAct LLM)  (ReAct LLM)                exit rules deterministik
                         │     └──── tools ─► executor ─► trading.ts ◄─┘
                         │                               │
                         └───────────────────────────────┼──► Hyperliquid REST (testnet / mainnet)
                                      rate limiter global (Redis, bobot per IP)
```

- **Satu LLM-agent per siklus per akun.** Kode memegang semua batas risiko; LLM hanya memilih koin/sisi/strategi.
- **Retry otomatis dimatikan** pada job (`attempts: 1`) agar aksi trading tidak terulang diam-diam.
- **Rate limit Hyperliquid per IP** dihitung global lewat Redis (budget default 1000 dari batas 1200 bobot/menit).

---

## 4. Skill agen (relevan dengan perp DEX)

Profit lewat **futures (perp)**, **spot**, dan **token long-tail/memecoin** di Hyperliquid. Indikator dihitung kode (bukan LLM).

| Strategi | Market | Ide |
|---|---|---|
| `perp_trend_momentum` | Perp | Ikuti tren (EMA20/EMA50 searah, RSI, rasio volume); LONG/SHORT |
| `perp_funding_contrarian` | Perp | Posisi kontra saat funding per jam ekstrem satu sisi dan momentum melemah; hindari membayar funding tinggi |
| `perp_memecoin_momentum` | Perp | Hanya untuk koin di `screening.memePerpWatchlist` **yang Anda tentukan sendiri** (tidak ditebak otomatis); leverage/SL ketat |
| `spot_longtail_momentum` | Spot (LONG) | Token spot USDC non-canonical (HIP-1) dengan lonjakan volume; wajib lolos cek spread/depth |

Catatan jujur: "memecoin" tidak punya flag resmi di API. Untuk perp, **Anda** mendaftarkan koinnya. Untuk spot, filter
`isCanonical = false` hanya heuristik "token long-tail", bukan klaim bahwa tokennya memecoin.

---

## 5. Prasyarat di WSL (Ubuntu) + VS Code

Letakkan proyek di filesystem Linux (mis. `~/meridian-hl`), **bukan** di `/mnt/c/...` (lebih lambat untuk `node_modules`).

```bash
# 1) WSL (di PowerShell Windows, sekali saja)
wsl --install -d Ubuntu

# 2) Node.js >= 22.12.0 (syarat SDK @nktkas/hyperliquid >= 0.33.0). Pasang nvm mengikuti README resmi nvm, lalu:
nvm install 22 && node -v

# 3) PostgreSQL & Redis
sudo apt update
sudo apt install -y postgresql postgresql-contrib redis-server
sudo service postgresql start
sudo service redis-server start
redis-cli ping            # -> PONG

# 4) Database. CREATEDB diperlukan Prisma migrate dev (shadow database)
sudo -u postgres psql -c "CREATE USER meridian WITH PASSWORD 'meridian' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE meridian_hl OWNER meridian;"
```

Alternatif tanpa apt: `docker compose up -d` (file `docker-compose.yml` menyiapkan Postgres 16 + Redis 7 dengan `noeviction`).

Redis untuk BullMQ sebaiknya memakai `maxmemory-policy noeviction` agar job tidak terhapus saat memori penuh.
Untuk apt: tambahkan `maxmemory-policy noeviction` di `/etc/redis/redis.conf`, lalu `sudo service redis-server restart`.

VS Code: instal ekstensi **WSL**, lalu dari terminal WSL: `cd ~/meridian-hl && code .`.

---

## 6. Langkah setup (urutan aman)

```bash
cd ~/meridian-hl
npm install
cp .env.example .env
npm run gen-key          # salin hasilnya ke ENCRYPTION_KEY di .env
# isi juga: JWT_SECRET (>=32 karakter), LLM_API_KEY, LLM_MODEL (DATABASE_URL & REDIS_URL sudah cocok dengan langkah §5)

npm run prisma:generate                    # membuat ./generated/prisma
npm run prisma:migrate -- --name init      # membuat tabel
npm test                                   # 40 test logika murni harus lulus
npm run typecheck                          # laporkan/perbaiki bila ada error tipe
HL_ENV=TESTNET npm run smoke:hl            # uji read-only ke Hyperliquid (lihat §13)
```

Jalankan di dua terminal VS Code:

```bash
npm run dev:api       # REST API  (default http://127.0.0.1:3000)
npm run dev:worker    # worker BullMQ (screening/management/monitor/learning/actions)
```

> Setelah mengubah `prisma/schema.prisma` jalankan lagi `npm run prisma:generate`.

---

## 7. Onboarding user (testnet dulu)

### 7.1 Siapkan akun & dana testnet
Menurut docs Hyperliquid, faucet testnet mensyaratkan Anda **sudah pernah deposit di mainnet dengan alamat yang sama**, lalu
dapat 1.000 mock USDC di `https://app.hyperliquid-testnet.xyz/drip`. Login via email menghasilkan alamat berbeda di mainnet
dan testnet (ekspor wallet email lalu impor ke wallet extension bila perlu).
Jika belum bisa, jalankan akun dalam **dry-run** (tidak butuh dana; memakai `paperEquityUsd`).

### 7.2 Alur API (contoh `curl`)

```bash
BASE=http://127.0.0.1:3000
# 1. daftar → dapat token
TOKEN=$(curl -s $BASE/auth/register -H 'content-type: application/json' \
  -d '{"email":"saya@contoh.com","password":"kata-sandi-panjang"}' | jq -r .token)

# 2. buat akun TESTNET (server membuat API wallet/agent, key terenkripsi AES-256-GCM)
curl -s $BASE/accounts -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"env":"TESTNET","masterAddress":"0xALAMAT_AKUN_HYPERLIQUID_ANDA"}'
# → catat "id" akun dan "agentAddress"
```

### 7.3 Setujui API wallet dari akun master (dilakukan LOKAL oleh pemilik akun)
```bash
MASTER_PRIVATE_KEY=0x... AGENT_ADDRESS=0x...(agentAddress) HL_ENV=TESTNET npm run approve-agent
```
Private key master **tidak pernah dikirim ke server platform**; skrip ini berjalan di mesin Anda dan memanggil aksi
`approveAgent`. API wallet hanya bisa **menandatangani** (docs: "API wallets are only used to sign"); platform tidak memegang kunci master.

Aturan dari docs yang perlu diketahui: 1 API wallet tanpa nama + maks 3 bernama per akun; kedaluwarsa kustom maks 180 hari
(`valid_until`); API wallet bisa dipangkas (pruned) bila didaftarkan ulang, kedaluwarsa, atau akun tak lagi punya dana, dan docs
menyarankan **tidak memakai ulang** alamat agent yang sudah di-deregister.

### 7.4 Verifikasi, konfigurasi, aktifkan
```bash
ID=<id akun>
curl -s -X POST $BASE/accounts/$ID/verify   -H "authorization: Bearer $TOKEN"   # {"verified":true,...}
curl -s -X PATCH $BASE/accounts/$ID/config  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"risk":{"maxLeverage":3,"riskPerTradePct":0.5},"screening":{"memePerpWatchlist":[]}}'
curl -s -X POST $BASE/accounts/$ID/activate -H "authorization: Bearer $TOKEN"   # mulai dalam DRY-RUN (default)
curl -s -X POST $BASE/accounts/$ID/run/screen -H "authorization: Bearer $TOKEN" # picu 1 siklus sekarang
curl -s $BASE/accounts/$ID/decisions -H "authorization: Bearer $TOKEN"
curl -s $BASE/accounts/$ID/positions -H "authorization: Bearer $TOKEN"
```
Setelah hasil dry-run masuk akal selama beberapa hari, baru: `PATCH /accounts/:id/mode {"dryRun":false}` (testnet).
**MAINNET live** ditolak server kecuali `ALLOW_MAINNET_LIVE=true` di `.env` dan akun terverifikasi.

### 7.5 Daftar endpoint

| Metode & path | Fungsi |
|---|---|
| `POST /auth/register`, `POST /auth/login` | Token JWT (7 hari) |
| `GET /accounts`, `POST /accounts`, `DELETE /accounts/:id` | Kelola akun (satu per env per user) |
| `POST /accounts/:id/verify` | Cek API wallet sudah disetujui (info `userRole`) |
| `PATCH /accounts/:id/config` | Ubah config (divalidasi zod, deep-merge dengan default) |
| `PATCH /accounts/:id/mode` | `dryRun` true/false |
| `POST /accounts/:id/activate`, `/pause` | Pasang/lepas jadwal BullMQ |
| `GET /accounts/:id/state` | Ekuitas & saldo |
| `GET /accounts/:id/positions`, `/decisions`, `/lessons`, `/runs`, `/performance` | Data & statistik |
| `POST /accounts/:id/positions/:pid/close` | Tutup posisi (lewat antrian) |
| `POST /accounts/:id/run/screen` atau `/run/manage` | Picu siklus manual |
| `POST /accounts/:id/chat` | Tanya agen GENERAL (read-only) |

---

## 8. Konfigurasi akun (`PATCH /accounts/:id/config`)

Default ada di `src/accountConfig.ts`. Ringkasan:

- `markets`: `perp`, `spot` (boolean).
- `risk`: `maxOpenPositions`, `riskPerTradePct` (% ekuitas yang hilang bila SL kena), `maxPositionNotionalUsd`, `maxLeverage`,
  `marginMode` (`isolated`|`cross`), `maxDailyLossPct` (circuit breaker), `cooldownMinutes`, `minOrderNotionalUsd`,
  `maxSlippagePct`, `maxSpreadPct`, `paperEquityUsd`, `simFeePctPerSide`.
- `exits`: `stopLossPct`, `takeProfitPct` (0 = off), `trailing{enabled,triggerPct,dropPct}`, `maxHoldHours`, `minLiqDistancePct`, `maxAdverseFundingPerHour`.
- `screening.perp`: `minDayNtlVlmUsd`, `minOpenInterestUsd`, `maxAbsFundingPerHour`, `minAbs24hChangePct`, `topN`.
- `screening.spot`: `universe` (`longtail`|`canonical`|`all`), `minDayNtlVlmUsd`, `maxSpreadPct`, `minAbs24hChangePct`, `topN`.
- `screening.memePerpWatchlist`: daftar koin perp yang Anda anggap memecoin.
- `schedule`: `screeningIntervalMin`, `managementIntervalMin`, `monitorIntervalSec`.
- `models`: override model LLM per peran. `agent.maxSteps`.

**Cara ukuran posisi ditentukan (oleh kode, bukan LLM):** `notional = (ekuitas × riskPerTradePct%) / slPct%`, dibatasi
`maxPositionNotionalUsd` dan `saldo tersedia × leverage × 0,95`; jika di bawah `minOrderNotionalUsd` order tidak dikirim.
SL posisi boleh **diperketat** oleh agen, tidak boleh dilonggarkan.

---

## 9. Pengaman bawaan

1. Default **dry-run**; MAINNET live butuh `ALLOW_MAINNET_LIVE=true` + `dryRun=false` + API wallet terverifikasi.
2. Validasi ulang dengan data segar + order book sebelum membuka posisi (volume, OI, funding, spread).
3. Ukuran posisi, leverage, SL ditentukan kode; LLM tidak bisa menaikkan batas.
4. Circuit breaker rugi harian, cooldown per koin, blacklist, satu posisi per koin, batas posisi terbuka.
5. Perp live: **stop loss trigger reduce-only dipasang di exchange**; bila gagal dipasang, posisi **langsung ditutup**.
6. Monitor deterministik tiap `monitorIntervalSec` (tanpa LLM) + rekonsiliasi dengan exchange (SL kena/likuidasi/manual).
7. Lock Redis per akun; job tanpa retry otomatis.
8. Kunci API wallet terenkripsi AES-256-GCM (`ENCRYPTION_KEY`), tidak pernah dikembalikan oleh API.
9. Rate limiter global bobot per menit (docs: 1200/menit per IP).

**Keterbatasan yang disengaja:** posisi **spot** tidak punya stop loss di sisi exchange (hanya ditegakkan oleh monitor
tiap menit); biaya funding perp tidak dimasukkan ke PnL realisasi; `PnL%` posisi dihitung terhadap **pergerakan harga**.

---

## 10. Operasional

- Ubah config / `activate` otomatis menyinkronkan jadwal BullMQ. Worker menyinkronkan ulang semua akun aktif saat boot.
- Skala: jalankan lebih dari satu proses worker (`npm run start:worker`); lock Redis mencegah dua siklus untuk akun yang sama.
- Produksi: gunakan `npm run prisma:deploy`, proses manager (mis. PM2/systemd), HTTPS di depan API, dan simpan `.env` dengan izin ketat.
- Cadangkan `ENCRYPTION_KEY`: kehilangannya membuat semua API wallet tersimpan tidak bisa didekripsi.

---

## 11. Troubleshooting

| Gejala | Penyebab umum | Solusi |
|---|---|---|
| `ENCRYPTION_KEY harus 64 karakter hex` | Belum diisi | `npm run gen-key` |
| `ECONNREFUSED 6379` | Redis belum jalan | `sudo service redis-server start` |
| Prisma: `permission denied to create database` | User Postgres tanpa `CREATEDB` | `ALTER USER meridian CREATEDB;` |
| `Cannot find module '../generated/prisma/client'` | Client belum digenerate | `npm run prisma:generate` |
| `verified:false` | `approveAgent` belum dijalankan / alamat salah | Ulangi §7.3 dengan `agentAddress` dari respons |
| Query akun kosong | Memakai alamat agent, bukan alamat master | Docs: data akun harus di-query dengan alamat master/sub-account |
| `Order must have minimum value of $10` | Notional di bawah minimum | Naikkan `maxPositionNotionalUsd`/ekuitas; `minOrderNotionalUsd` ≥ 10 |
| Order ditolak soal tick | Harga tidak sesuai aturan tick | Sudah dibulatkan otomatis; laporkan jika masih terjadi |
| `Action already expired` / error nonce | Jam WSL melenceng | Sinkronkan jam WSL (`sudo hwclock -s`) |
| Job `lock` terus dilewati | Siklus sebelumnya masih berjalan | Normal; lock otomatis habis (maks 10 menit) |

---

## 12. Fakta Hyperliquid yang dipakai (sumber: docs resmi)

- REST: mainnet `https://api.hyperliquid.xyz`, testnet `https://api.hyperliquid-testnet.xyz` (`/info`, `/exchange`).
- Asset ID perp = indeks di `meta.universe`; spot = `10000 + index` dari `spotMeta`; ID spot ≠ ID token dan berbeda antara mainnet/testnet.
- Aturan harga: maks 5 angka signifikan dan ≤ `MAX_DECIMALS − szDecimals` desimal (MAX_DECIMALS 6 perp, 8 spot); bilangan bulat selalu valid; size dibulatkan ke `szDecimals`; trailing zero dibuang saat signing.
- Order: `a,b,p,s,r,t` dengan TIF `Alo|Ioc|Gtc`, trigger `{isMarket,triggerPx,tpsl}`, `grouping` `na|normalTpsl|positionTpsl`; respons `resting|filled|error`.
- Nonce: 100 nonce tertinggi per signer disimpan; harus dalam rentang (T − 2 hari, T + 1 hari). Satu API wallet per proses trading disarankan.
- Rate limit per IP: 1200 bobot/menit; `exchange` bobot `1 + floor(n/40)`; info ringan 2 (`allMids, l2Book, clearinghouseState, orderStatus, spotClearinghouseState, exchangeStatus`), `userRole` 60, lainnya 20.
- Funding dibayar **tiap jam**; kontrak: long membayar short jika funding positif.
- `l2Book`: `levels[0]` = bid, `levels[1]` = ask. `candleSnapshot`: maks 5000 candle terbaru; interval `1m…1M`.
- Di bawah unified account / portfolio margin, saldo trading bersumber dari `spotClearinghouseState`.
- Verifikasi agent: info `userRole` mengembalikan `{"role":"agent","data":{"user":"0x…"}}`.

---

## 13. Hal yang BELUM terverifikasi / asumsi — uji di testnet

Jalankan `HL_ENV=TESTNET npm run smoke:hl` dan perhatikan baris `FAIL`. Semua panggilan SDK terkonsentrasi di `src/hl/client.ts`
dan `src/hl/market.ts`/`account.ts`/`trade.ts`, sehingga perbaikan terlokalisasi.

1. **Nama method & parameter SDK** (`@nktkas/hyperliquid` 0.33.3, dipin): `info.metaAndAssetCtxs`, `spotMetaAndAssetCtxs`, `userAbstraction`, `userRole`, `userFillsByTime`, `fundingHistory`, `candleSnapshot({coin,interval,startTime})`, `exchange.approveAgent({agentAddress,agentName})`. Yang terkonfirmasi dari sumber: `InfoClient/ExchangeClient/HttpTransport({isTestnet})`, `allMids`, `meta`, `l2Book`, `clearinghouseState`, `order`, `cancel`, `updateLeverage`.
2. **Alignment** `ctxs[i]` ↔ `universe[i]` (perp & spot) diasumsikan berdasarkan posisi array (kode melempar error bila panjangnya beda).
3. **`openInterest`** diasumsikan satuan koin dasar → `oiUsd = openInterest × markPx`.
4. **Order setara-market** dibuat sebagai limit **IOC** berharga agresif (docs hanya mendefinisikan TIF; pola ini praktik umum, bukan fitur eksplisit docs).
5. **Stop loss exchange**: trigger market reduce-only, `p = triggerPx`, `grouping: "na"`, size eksplisit. Perilakunya (terutama penanganan slippage trigger) harus dicoba di testnet.
6. **Nama koin pada fill spot** (`@107`, `PURR/USDC`) dan kunci `allMids` untuk spot diasumsikan sama dengan nama universe.
7. **PnL realisasi** = Σ`closedPnl` − Σ`fee` dari `userFillsByTime` sejak waktu buka untuk koin itu.
8. **Minimum order $10** berasal dari contoh pesan error di docs; minimum spot bisa berbeda.
9. **Mode akun**: logika saldo untuk unified/portfolio margin hanya mengikuti catatan docs; belum diuji. Disarankan memakai akun mode standar di tahap awal.
10. **`updateLeverage` pada aset isolated-only** dan perilaku margin isolated: belum diuji.
11. Semua **angka default** (threshold, SL, trailing, dll.) adalah placeholder, bukan hasil backtest.

---

## 14. Struktur proyek

```
prisma/schema.prisma        model data (User, HlAccount, Position, Decision, Lesson, BlacklistEntry, CycleRun)
src/api/server.ts           REST API (auth, akun, config, data, aksi)
src/workers/index.ts        worker BullMQ + sinkronisasi jadwal
src/cycles.ts               siklus screening / management / monitor / evolve (dengan lock)
src/agent/                  prompt, tools (per peran), executor, ReAct loop
src/trading.ts              buka/tutup posisi + monitor + semua pengaman
src/rules/exits.ts          exit rules deterministik (murni, teruji)
src/screening/screen.ts     screening perp & spot
src/learning/               lesson + evolusi threshold
src/hl/                     adapter SDK, market data, akun, order, format tick, rate limiter
test/                       40 unit test (logika murni)
scripts/                    approve-agent, hl-smoke, gen-encryption-key
```

---

## 15. Pengembangan lanjutan (belum ada)

Stop loss spot di exchange (bila didukung), memasukkan funding ke PnL, bobot sinyal "Darwinian" seperti Meridian,
sharing lesson antar user (opt-in), UI web, perintah Telegram masuk, backtest untuk menentukan threshold.

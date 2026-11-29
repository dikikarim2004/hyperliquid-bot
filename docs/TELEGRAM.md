# Bot Telegram multiuser (testnet & mainnet)

Proses terpisah: `npm run dev:bot` (atau `npm run start:bot`). Syarat: PostgreSQL + Redis + worker berjalan, `TELEGRAM_BOT_TOKEN` (dari @BotFather) terisi.
**Jalankan hanya satu instans bot** (dua proses `getUpdates` pada token yang sama saling bentrok).

## Perubahan skema (WAJIB migrasi)
`User.email` dan `passwordHash` kini opsional; tambah `telegramUserId` (unik), `telegramUsername`, `mainnetAllowed` (default false).
Jika sebelumnya sudah `migrate dev --name init`: `npm run prisma:migrate -- --name telegram` lalu `npm run prisma:generate`.

## Konfigurasi baru (.env)
- `TELEGRAM_BOT_TOKEN` — wajib untuk bot.
- `TELEGRAM_ADMIN_IDS` — id numerik Telegram admin (koma). Admin harus `/start` dulu.
- `MAINNET_NOTIONAL_CAP_USD` — batas notional per posisi khusus MAINNET (default 50, 0 = nonaktif).

## Alur pengguna
1. `/start` → akun user dibuat otomatis dari identitas Telegram.
2. `/new testnet 0xALAMAT_HL_ANDA` → bot membuat API wallet (agent), mengenkripsinya, lalu menampilkan perintah `approve-agent` yang dijalankan **di mesin Anda sendiri**. Private key master tidak pernah dikirim ke bot (pesan berisi 64-hex dihapus best-effort dan diberi peringatan).
3. `/verify` → `/activate` → pantau dengan `/status`, `/positions`, `/decisions`. Awalnya **dry-run**.
4. `/set risk.maxLeverage 3` mengubah config (divalidasi skema yang sama dengan REST; kunci salah ditolak).
5. `/mode live` — TESTNET langsung; MAINNET butuh `/confirm <kode>` (berlaku 120 dtk, sekali pakai).

## Pengaman mainnet live (semua harus terpenuhi)
`ALLOW_MAINNET_LIVE=true` di server **dan** user di allowlist (`/allow <telegram_id|email>` oleh admin) **dan** agent terverifikasi **dan** akun `dryRun=false` (dengan konfirmasi). Dicek saat permintaan dan lagi setiap siklus (`computeLive`). Ditambah batas notional MAINNET.

## Perbaikan keselamatan yang ikut
- Posisi live (`simulated=false`) kini selalu dikelola/ditutup lewat exchange meski akun diubah ke dry-run, agent tak terverifikasi, atau mainnet dimatikan. Sebelumnya posisi nyata bisa ditandai CLOSED di DB tanpa order tutup.
- Hapus akun ditolak bila masih ada posisi live terbuka (REST dan Telegram).

## Batasan yang diketahui
- `/pause` menghentikan pemantauan posisi live (SL perp di exchange tetap ada; spot tidak punya SL). Bot memperingatkan.
- Tidak ada rate limit di REST API (bot punya: 30 pesan/menit, `/ask` 5 per 10 menit per user).
- `deleteMessage` untuk pesan berisi kunci bersifat best-effort.
- Integrasi nyata (Telegram, Hyperliquid, LLM) belum pernah dijalankan oleh saya; lihat daftar uji di bawah.

## Urutan uji
1. `npm install`, `npm run prisma:migrate -- --name telegram`, `npm run prisma:generate`, `npm run typecheck`, `npm test`.
2. `npm run smoke:hl` (memverifikasi asumsi SDK/respons Hyperliquid).
3. Bot: `/start`, `/new testnet ...`, approve-agent, `/verify`, `/activate`, biarkan dry-run beberapa siklus.
4. `/mode live` di testnet (butuh dana testnet), amati `/positions` dan notifikasi.
5. Mainnet: `/new mainnet`, dry-run dulu; admin `/allow`; `ALLOW_MAINNET_LIVE=true`; `/mode mainnet live` + `/confirm`; mulai dengan cap kecil.

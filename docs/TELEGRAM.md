# Bot Telegram multiuser (testnet & mainnet)

Proses terpisah: `npm run dev:bot` (atau `npm run start:bot`). Syarat: PostgreSQL + Redis + worker berjalan, `TELEGRAM_BOT_TOKEN` (dari @BotFather) terisi.
**Jalankan hanya satu instans bot** (dua proses `getUpdates` pada token yang sama saling bentrok).

## Perubahan skema (WAJIB migrasi)
- `User`: `email`/`passwordHash` opsional; tambah `telegramUserId` (unik), `telegramUsername`, `mainnetAllowed`, `activeAccountId`.
- `HlAccount`: unique key berubah dari `(userId, env)` menjadi `(userId, env, masterAddress)` supaya satu user bisa punya beberapa wallet per jaringan.

`npm run prisma:migrate -- --name telegram-wallets` lalu `npm run prisma:generate`.
Kode baru menyimpan `masterAddress` huruf kecil dan membandingkan tanpa peduli huruf besar/kecil, jadi data lama tetap terbaca. Opsional merapikan data lama: `UPDATE "HlAccount" SET "masterAddress" = lower("masterAddress");` (nama tabel mengikuti nama model Prisma; cek dulu di DB Anda).

## Konfigurasi (.env)
- `TELEGRAM_BOT_TOKEN` — wajib untuk bot.
- `TELEGRAM_ADMIN_IDS` — id numerik Telegram admin (koma). Admin harus `/start` dulu.
- `MAINNET_NOTIONAL_CAP_USD` — batas notional per posisi khusus MAINNET (default 50, 0 = nonaktif).

## Menu Wallets
`/wallets` menampilkan daftar wallet (nomor `#1`, `#2`, ...), wallet **[AKTIF]**, status verifikasi, auto-trading dan mode, plus tombol: **Pilih #n** (jadikan aktif) dan **+ Import TESTNET / MAINNET**. Semua tombol punya perintah teks setara.

| Perintah | Fungsi |
|---|---|
| `/wallets import <testnet\|mainnet> [label]` | Mulai import; kirim private key sebagai pesan berikutnya (berlaku 120 dtk, `/cancel` untuk batal) |
| `/wallets use #n` | Jadikan wallet aktif |
| `/wallets remove #n` | Hapus wallet (butuh `/confirm`; ditolak bila ada posisi live terbuka) |
| `/new <env> <alamat>` | Buat wallet TANPA private key (agent dibuat server, disetujui manual dengan `npm run approve-agent`) |

**Arti "wallet aktif":** wallet default yang dipakai semua perintah (`/status`, `/set`, `/mode`, `/positions`, ...). Untuk wallet lain tulis `#n` atau `testnet|mainnet` di depan argumen, mis. `/status #2`, `/mode mainnet live`. Bila tidak ada wallet aktif dan wallet lebih dari satu, atau env ambigu, bot meminta Anda memilih (tidak pernah menebak). **Auto-trading** (jadwal screening/management) tetap diatur per wallet dengan `/activate` dan `/pause`, jadi beberapa wallet bisa berjalan bersamaan. Wallet pertama otomatis menjadi aktif; menghapus wallet aktif mengosongkan pilihan.
Maksimal 10 wallet per user.

## Cara import private key bekerja
Jenis kunci ditentukan dari exchange: info `userRole` pada alamat turunan kunci (role: `missing`, `user`, `agent`, `vault`, `subAccount`).
- **`agent`** (kunci API wallet): disimpan terenkripsi AES-256-GCM; master diambil dari `data.user`; langsung terverifikasi.
- **`user`** (kunci wallet utama): dipakai SEKALI untuk `approveAgent` ke API wallet baru buatan server, lalu tidak disimpan. Yang disimpan hanya kunci API wallet baru (terenkripsi). Verifikasi akhir lewat `userRole` lagi.
- `missing`, `vault`, `subAccount`: ditolak tanpa efek apa pun.

Pengaman: pesan kunci dihapus **sebelum** diproses; kunci tidak pernah masuk balasan, log, database, atau Redis (state import hanya menyimpan env dan label); pesan error disamarkan dari pola 64-hex; kunci yang dikirim di luar alur import ditolak, dihapus, dan diberi peringatan; duplikasi (milik sendiri atau wallet terverifikasi milik user lain) dicek sebelum aksi on-chain; mulai import dibatasi 5 per 10 menit per user; hanya chat pribadi.

### Risiko yang harus dipahami (tidak bisa dihilangkan oleh kode)
- Pesan melewati server Telegram dan server bot. Penghapusan pesan bersifat best-effort (Telegram menolak menghapus pesan lebih dari 48 jam; bila gagal bot memberi tahu Anda).
- Kunci wallet utama yang dikirim sempat berada di memori proses bot. Gunakan **kunci API wallet** bila bisa: ia tidak dapat menarik dana. Pakai wallet khusus dengan dana secukupnya.
- Siapa pun yang menguasai akun Telegram user atau server/`ENCRYPTION_KEY` dapat memakai API wallet tersimpan untuk trading (bukan menarik dana).

## Alur pengguna
1. `/start` → akun dibuat otomatis dari identitas Telegram.
2. `/wallets import testnet` (atau `/new` untuk jalur tanpa kunci) → `/verify` bila perlu → `/activate`. Awalnya **dry-run**.
3. `/set risk.maxLeverage 3` mengubah config (divalidasi skema yang sama dengan REST; kunci salah ditolak).
4. `/mode live` — TESTNET langsung; MAINNET butuh `/confirm <kode>` (120 dtk, sekali pakai).

## Pengaman mainnet live (semua harus terpenuhi)
`ALLOW_MAINNET_LIVE=true` di server **dan** user di allowlist (`/allow <telegram_id|email>` oleh admin) **dan** agent terverifikasi **dan** wallet `dryRun=false` (dengan konfirmasi). Dicek saat permintaan dan setiap siklus (`computeLive`). Ditambah batas notional MAINNET.

## Perbaikan keselamatan yang ikut
- Posisi live (`simulated=false`) selalu dikelola/ditutup lewat exchange meski wallet diubah ke dry-run, agent tak terverifikasi, atau mainnet dimatikan. Sebelumnya posisi nyata bisa ditandai CLOSED di DB tanpa order tutup.
- Hapus wallet ditolak bila masih ada posisi live terbuka (REST dan Telegram).

## Batasan yang diketahui
- `/pause` menghentikan pemantauan posisi live (SL perp di exchange tetap ada; spot tidak punya SL). Bot memperingatkan.
- Konflik antar-user dicek saat import (wallet terverifikasi milik user lain ditolak); `/new` tidak membuktikan kepemilikan alamat, jadi dua user bisa membuat wallet untuk alamat yang sama dan konflik baru terdeteksi saat salah satunya mengimpor. Dua bot yang sama-sama terverifikasi pada satu master tidak dicegah di jalur `/verify`.
- Tidak ada rate limit di REST API (bot punya: 30 pesan/menit, `/ask` 5 per 10 menit, import 5 per 10 menit per user).
- Integrasi nyata (Telegram, Hyperliquid, LLM) belum pernah dijalankan; pengujian saya memakai stub/fake.

## Urutan uji
1. `npm install`, migrasi + `prisma:generate`, `npm run typecheck`, `npm test`.
2. `npm run smoke:hl` (memverifikasi asumsi SDK/respons Hyperliquid, termasuk `userRole` dan `approveAgent` yang dipakai alur import).
3. Bot: `/start`, `/wallets import testnet` dengan **kunci API wallet testnet** dulu (jalur paling aman), `/activate`, biarkan dry-run beberapa siklus.
4. Uji jalur kunci wallet utama di testnet saja, dengan wallet testnet.
5. `/mode live` di testnet (butuh dana testnet), amati `/positions` dan notifikasi.
6. Mainnet: import/`/new`, dry-run dulu; admin `/allow`; `ALLOW_MAINNET_LIVE=true`; `/mode mainnet live` + `/confirm`; mulai dengan cap kecil.

import type { AccountCtx } from "../trading";
import type { AgentRole } from "../types";

const STRATEGIES = `STRATEGI YANG TERSEDIA (pilih satu per posisi; semua angka threshold ada di kode, bukan di sini):
- perp_trend_momentum (futures): ikuti tren ketika EMA20 dan EMA50 searah, harga di sisi yang sama, RSI tidak ekstrem berlawanan, volume candle terakhir di atas rata-rata. LONG saat tren naik, SHORT saat tren turun.
- perp_funding_contrarian (futures): hanya jika funding per jam condong ekstrem ke satu sisi DAN harga mulai melemah searah posisi kontra (mis. funding positif tinggi + momentum naik habis -> SHORT). Funding yang kita bayar mengurangi hasil; hindari posisi yang membayar funding tinggi.
- perp_memecoin_momentum (futures): hanya untuk koin pada memePerpWatchlist milik user. Volatilitas tinggi: gunakan leverage rendah dan SL ketat; jangan mengejar candle yang sudah memanjang jauh dari EMA20.
- spot_longtail_momentum (spot, LONG saja): token spot USDC non-canonical (HIP-1 long-tail, termasuk memecoin) dengan lonjakan volume dan tren naik yang terkonfirmasi. Wajib cek spread dan depth order book; hindari jika depth tipis atau spread lebar.`;

export async function buildSystemPrompt(role: AgentRole, ctx: AccountCtx, lessons: string[], recentDecisions: string[]): Promise<string> {
  const c = ctx.cfg;
  const header = `Kamu adalah agen trading otonom untuk Hyperliquid (${ctx.env}${ctx.live ? "" : ", MODE SIMULASI/DRY-RUN"}). Peran: ${role}.
Kamu bekerja dengan data yang dikembalikan tool. JANGAN mengarang harga, angka, atau hasil tool. Jika data tidak cukup, pilih skip.
Ukuran posisi, leverage maksimum, stop loss, dan batas risiko DIHITUNG & DIPAKSAKAN oleh kode; kamu hanya memilih koin, sisi, strategi, dan alasan.`;
  const limits = `BATAS AKUN: maks ${c.risk.maxOpenPositions} posisi, leverage maks ${c.risk.maxLeverage}x, SL ${c.exits.stopLossPct}% (boleh diperketat, tidak boleh dilonggarkan), risiko ${c.risk.riskPerTradePct}% ekuitas per trade, market aktif: ${[c.markets.perp && "perp", c.markets.spot && "spot"].filter(Boolean).join(", ")}, strategi aktif: ${c.strategies.join(", ")}.`;
  const memory = `PELAJARAN TERBARU:\n${lessons.length ? lessons.map((l) => `- ${l}`).join("\n") : "- (belum ada)"}\n\nKEPUTUSAN TERBARU:\n${recentDecisions.length ? recentDecisions.map((d) => `- ${d}`).join("\n") : "- (belum ada)"}`;
  if (role === "SCREENER") {
    return `${header}\n\n${STRATEGIES}\n\n${limits}\n\nTUGAS: panggil screen_perp_candidates dan/atau screen_spot_candidates, telaah 1-3 kandidat teratas dengan get_asset_detail dan get_indicators (dan get_funding_history untuk perp), lalu berpegang pada bukti: buka SATU posisi dengan open_position bila setup jelas, atau panggil skip_cycle dengan alasan. Jangan membuka lebih dari satu posisi per siklus.\n\n${memory}`;
  }
  if (role === "MANAGER") {
    return `${header}\n\n${limits}\n\nTUGAS: untuk setiap posisi terbuka, evaluasi dengan get_open_positions, get_indicators dan get_asset_detail. Stop loss, take profit, trailing, batas waktu, dan jarak likuidasi sudah dijalankan otomatis oleh kode; tugasmu menilai apakah tesis masih berlaku. Panggil close_position bila tesis rusak (mis. tren berbalik melawan posisi, volume mengering, spread melebar), atau hold_position dengan alasan.\n\n${memory}`;
  }
  return `${header}\n\n${STRATEGIES}\n\n${limits}\n\nPeran GENERAL bersifat analisis/read-only. Jawab ringkas dan faktual berdasarkan data tool.\n\n${memory}`;
}

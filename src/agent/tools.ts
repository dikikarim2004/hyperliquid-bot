import type { AgentRole } from "../types";

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "function" as const,
  function: { name, description, parameters: { type: "object", properties, required } },
});

const market = { type: "string", enum: ["PERP", "SPOT"] };

export const TOOL_DEFS = [
  fn("get_account_state", "Saldo/ekuitas akun, mode akun, dan posisi perp di exchange (atau paper equity jika dry-run)."),
  fn("get_open_positions", "Posisi terbuka milik agen ini beserta PnL% harga terakhir, peak, dan status trailing."),
  fn("screen_perp_candidates", "Kandidat futures (perp) yang lolos filter likuiditas/OI/funding, sudah diurutkan skor."),
  fn("screen_spot_candidates", "Kandidat spot USDC (termasuk token HIP-1 long-tail/memecoin sesuai config) yang lolos filter."),
  fn("get_asset_detail", "Snapshot satu aset + ringkasan order book (spread, depth ±1%).", { market, coin: { type: "string" } }, ["market", "coin"]),
  fn("get_indicators", "Indikator dihitung kode (EMA20/50, RSI14, ATR14, rasio volume, tren) + 8 candle terakhir.", {
    market, coin: { type: "string" }, interval: { type: "string", enum: ["5m", "15m", "1h", "4h"] },
  }, ["market", "coin"]),
  fn("get_funding_history", "Riwayat funding per jam sebuah perp (default 24 jam).", { coin: { type: "string" }, hours: { type: "number" } }, ["coin"]),
  fn("get_recent_decisions", "Keputusan terbaru agen (open/close/skip/blocked) untuk konteks.", { limit: { type: "number" } }),
  fn("open_position", "Buka posisi. Ukuran dihitung KODE dari risiko; agen hanya memilih koin/sisi/strategi. Spot hanya LONG.", {
    market, coin: { type: "string" }, side: { type: "string", enum: ["LONG", "SHORT"] },
    strategy: { type: "string", enum: ["perp_trend_momentum", "perp_funding_contrarian", "perp_memecoin_momentum", "spot_longtail_momentum"] },
    leverage: { type: "number" }, stop_loss_pct: { type: "number" }, thesis: { type: "string" },
  }, ["market", "coin", "side", "strategy", "thesis"]),
  fn("close_position", "Tutup satu posisi terbuka.", { position_id: { type: "string" }, reason: { type: "string" } }, ["position_id", "reason"]),
  fn("hold_position", "Catat keputusan menahan posisi (STAY) beserta alasan.", { position_id: { type: "string" }, reason: { type: "string" } }, ["position_id", "reason"]),
  fn("skip_cycle", "Tidak membuka posisi pada siklus ini; wajib beri ringkasan dan alasan.", { summary: { type: "string" }, reason: { type: "string" } }, ["summary", "reason"]),
  fn("add_to_blacklist", "Larang koin untuk akun ini.", { coin: { type: "string" }, reason: { type: "string" } }, ["coin", "reason"]),
  fn("add_lesson", "Simpan pelajaran/aturan baru untuk siklus berikutnya.", { text: { type: "string" } }, ["text"]),
];

const READ = ["get_account_state", "get_open_positions", "get_asset_detail", "get_indicators", "get_funding_history", "get_recent_decisions"];

// Pembatasan permukaan aksi per peran (padanan SCREENER_TOOLS / MANAGER_TOOLS di Meridian).
export const ROLE_TOOLS: Record<AgentRole, Set<string>> = {
  SCREENER: new Set([...READ, "screen_perp_candidates", "screen_spot_candidates", "open_position", "skip_cycle", "add_to_blacklist"]),
  MANAGER: new Set([...READ, "close_position", "hold_position", "add_lesson"]),
  // GENERAL sengaja read-only + catatan; aksi trading hanya lewat REST/siklus terjadwal pada versi multi-user.
  GENERAL: new Set([...READ, "screen_perp_candidates", "screen_spot_candidates", "add_lesson", "add_to_blacklist"]),
};

export const ONCE_PER_SESSION = new Set(["open_position", "skip_cycle"]);

export function toolsForRole(role: AgentRole) {
  return TOOL_DEFS.filter((t) => ROLE_TOOLS[role].has(t.function.name));
}

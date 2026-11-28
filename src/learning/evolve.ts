// Evolusi threshold (terinspirasi lessons.js::evolveThresholds Meridian; implementasi ini ditulis ulang,
// bukan salinan). Batas perubahan 20% per langkah, minimal MIN_EVOLVE_POSITIONS posisi tertutup.
export const MIN_EVOLVE_POSITIONS = 5;
export const MAX_STEP = 0.2;

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Threshold minimum: naikkan jika pemenang konsisten berada di atas threshold dan pecundang di bawah pemenang. */
export function nudgeMin(current: number, winners: number[], losers: number[]): number {
  if (winners.length < 2 || losers.length < 2 || current <= 0) return current;
  const w = median(winners);
  const l = median(losers);
  if (!(w > current) || !(l < w)) return current;
  const target = (w + l) / 2;
  if (target <= current) return current;
  return Math.min(current * (1 + MAX_STEP), target);
}

/** Threshold maksimum: turunkan jika pecundang cenderung berada di atas pemenang dan di dekat/atas threshold. */
export function nudgeMax(current: number, winners: number[], losers: number[]): number {
  if (winners.length < 2 || losers.length < 2 || current <= 0) return current;
  const w = median(winners);
  const l = median(losers);
  if (!(w < current) || !(l > w)) return current;
  const target = (w + l) / 2;
  if (target >= current) return current;
  return Math.max(current * (1 - MAX_STEP), target);
}

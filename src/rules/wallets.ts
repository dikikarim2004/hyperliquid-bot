// Fungsi murni untuk fitur wallet (tanpa I/O).
export const MAX_WALLETS_PER_USER = 10;

export const normalizeAddress = (a: string): string => a.trim().toLowerCase();
export const isHexAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/** Private key valid = tepat 64 hex (boleh diawali 0x), seluruh teks. Mengembalikan bentuk 0x + huruf kecil. */
export function parsePrivateKey(text: string): `0x${string}` | null {
  const t = text.trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(t)) return null;
  return `0x${t.replace(/^0x/, "").toLowerCase()}`;
}

/** Samarkan apa pun yang menyerupai private key (64 hex) sebelum teks dikirim ke user atau ke log. */
export function redactSecrets(s: string): string {
  return s.replace(/(0x)?[0-9a-fA-F]{64}/g, "[disamarkan]");
}

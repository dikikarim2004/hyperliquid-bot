// Cache in-memory per proses dengan TTL dan dedupe request yang sedang berjalan.
const store = new Map<string, { exp: number; p: Promise<unknown> }>();

export function memo<T>(key: string, ttlMs: number, fn: () => Promise<T>, fresh = false): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (!fresh && hit && hit.exp > now) return hit.p as Promise<T>;
  const p = fn();
  store.set(key, { exp: now + ttlMs, p });
  p.catch(() => store.delete(key));
  return p;
}

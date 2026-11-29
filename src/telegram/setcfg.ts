// Membangun patch config dari perintah "/set <path> <nilai>" dan MEMVALIDASI-nya dengan skema yang sama
// dengan REST. Catatan: skema zod untuk objek bersarang membuang kunci tak dikenal secara diam-diam
// (hanya level atas yang strict), jadi di sini path dicek terhadap DEFAULT_CONFIG dan hasilnya dicek ulang.
import { DEFAULT_CONFIG } from "../accountConfig";
import { ConfigPatchSchema } from "../api/configSchema";

type Leaf = "number" | "boolean" | "string" | "array";
const MODEL_KEYS = new Set(["screening", "management", "general"]);

export function leafType(path: string[]): Leaf | null {
  if (path[0] === "models" && path.length === 2 && MODEL_KEYS.has(path[1])) return "string";
  let cur: unknown = DEFAULT_CONFIG;
  for (const k of path) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, k)) return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  if (Array.isArray(cur)) return "array";
  return typeof cur === "number" || typeof cur === "boolean" || typeof cur === "string" ? (typeof cur as Leaf) : null;
}

function parseValue(type: Leaf, raw: string): { value: unknown } | { error: string } {
  const t = raw.trim();
  if (type === "number") {
    const n = Number(t);
    return t === "" || !Number.isFinite(n) ? { error: `"${raw}" bukan angka` } : { value: n };
  }
  if (type === "boolean") {
    if (["true", "on", "ya"].includes(t.toLowerCase())) return { value: true };
    if (["false", "off", "tidak"].includes(t.toLowerCase())) return { value: false };
    return { error: "nilai harus true atau false" };
  }
  if (type === "array") {
    if (["-", "[]", "none", "kosong"].includes(t.toLowerCase())) return { value: [] };
    return { value: t.split(",").map((x) => x.trim()).filter(Boolean) };
  }
  return t === "" ? { error: "nilai kosong" } : { value: t };
}

function nest(path: string[], value: unknown): Record<string, unknown> {
  return path.reduceRight<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>;
}

function getAt(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function buildConfigPatch(rawPath: string, rawValue: string): { patch: Record<string, unknown>; path: string[]; value: unknown } | { error: string } {
  const path = rawPath.split(".");
  if (!path.every((k) => /^[A-Za-z][A-Za-z0-9]*$/.test(k))) return { error: "path tidak valid. Contoh: risk.maxLeverage" };
  const type = leafType(path);
  if (!type) return { error: `kunci "${rawPath}" tidak dikenal. Lihat /config untuk daftar kunci.` };
  const pv = parseValue(type, rawValue);
  if ("error" in pv) return { error: pv.error };
  const parsed = ConfigPatchSchema.safeParse(nest(path, pv.value));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { error: `nilai ditolak: ${i?.message ?? "tidak valid"}${i?.path?.length ? ` (${i.path.join(".")})` : ""}` };
  }
  const survived = getAt(parsed.data, path);
  if (JSON.stringify(survived) !== JSON.stringify(pv.value)) return { error: "nilai tidak diterima oleh skema (kunci tidak dikenal?)" };
  return { patch: parsed.data as Record<string, unknown>, path, value: pv.value };
}

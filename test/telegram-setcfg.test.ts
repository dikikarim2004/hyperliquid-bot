import { test } from "node:test";
import assert from "node:assert/strict";
import { buildConfigPatch } from "../src/telegram/setcfg";

test("angka valid dibangun menjadi patch bersarang", () => {
  const r = buildConfigPatch("risk.maxLeverage", "5");
  assert.ok(!("error" in r));
  assert.deepEqual((r as any).patch, { risk: { maxLeverage: 5 } });
});
test("boolean & path tiga tingkat", () => {
  const r: any = buildConfigPatch("exits.trailing.enabled", "off");
  assert.deepEqual(r.patch, { exits: { trailing: { enabled: false } } });
});
test("array: watchlist dipisah koma, dan bisa dikosongkan", () => {
  assert.deepEqual((buildConfigPatch("screening.memePerpWatchlist", "kPEPE, WIF") as any).patch, { screening: { memePerpWatchlist: ["kPEPE", "WIF"] } });
  assert.deepEqual((buildConfigPatch("screening.memePerpWatchlist", "-") as any).patch, { screening: { memePerpWatchlist: [] } });
});
test("kunci typo ditolak (zod bersarang membuang kunci tak dikenal secara diam-diam)", () => {
  assert.ok("error" in buildConfigPatch("risk.maxLeverag", "5"));
  assert.ok("error" in buildConfigPatch("foo.bar", "1"));
  assert.ok("error" in buildConfigPatch("risk", "1")); // bukan leaf
});
test("path berbahaya ditolak", () => {
  assert.ok("error" in buildConfigPatch("__proto__.x", "1"));
  assert.ok("error" in buildConfigPatch("risk..maxLeverage", "1"));
  assert.ok("error" in buildConfigPatch("constructor.name", "x"));
});
test("batas skema ditegakkan (leverage max 50, riskPerTrade max 5)", () => {
  assert.ok("error" in buildConfigPatch("risk.maxLeverage", "51"));
  assert.ok("error" in buildConfigPatch("risk.riskPerTradePct", "6"));
  assert.ok("error" in buildConfigPatch("risk.maxLeverage", "2.5")); // harus integer
});
test("tipe salah ditolak", () => {
  assert.ok("error" in buildConfigPatch("risk.maxLeverage", "abc"));
  assert.ok("error" in buildConfigPatch("exits.trailing.enabled", "mungkin"));
  assert.ok("error" in buildConfigPatch("risk.maxLeverage", ""));
});
test("enum: marginMode & universe & strategies", () => {
  assert.ok(!("error" in buildConfigPatch("risk.marginMode", "cross")));
  assert.ok("error" in buildConfigPatch("risk.marginMode", "random"));
  assert.ok("error" in buildConfigPatch("screening.spot.universe", "semua"));
  assert.ok("error" in buildConfigPatch("strategies", "ngawur"));
  assert.ok("error" in buildConfigPatch("strategies", "-")); // min 1
  assert.ok(!("error" in buildConfigPatch("strategies", "perp_trend_momentum")));
});
test("models.* string bebas yang diizinkan, kunci lain di models ditolak", () => {
  assert.ok(!("error" in buildConfigPatch("models.screening", "openai/gpt-oss-20b:free")));
  assert.ok("error" in buildConfigPatch("models.lain", "x"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, isAddress, looksLikePrivateKey, matchPrefix, parseCommand, resolveWalletRef } from "../src/telegram/parse";

test("parseCommand dasar, huruf besar, dan @bot", () => {
  assert.deepEqual(parseCommand("/Status  testnet", "MeridianBot"), { cmd: "status", args: ["testnet"] });
  assert.deepEqual(parseCommand("/mode@MeridianBot mainnet live", "MeridianBot"), { cmd: "mode", args: ["mainnet", "live"] });
  assert.equal(parseCommand("/mode@BotLain live", "MeridianBot"), null);
  assert.equal(parseCommand("halo"), null);
  assert.equal(parseCommand("/bad-cmd"), null);
});

const W = (id: string, env: "TESTNET" | "MAINNET") => ({ id, env });

test("resolveWalletRef: tanpa wallet -> error", () => {
  assert.ok("error" in resolveWalletRef([], [], null));
});
test("resolveWalletRef: default = wallet aktif; satu-satunya wallet dipakai bila belum ada yang aktif", () => {
  const ws = [W("a", "TESTNET"), W("b", "MAINNET")];
  assert.deepEqual(resolveWalletRef(["risk.maxLeverage", "3"], ws, "b"), { idx: 1, rest: ["risk.maxLeverage", "3"] });
  assert.deepEqual(resolveWalletRef(["x"], [W("a", "TESTNET")], null), { idx: 0, rest: ["x"] });
  assert.deepEqual(resolveWalletRef(["x"], [W("a", "TESTNET")], "id-basi"), { idx: 0, rest: ["x"] }); // pointer aktif basi
});
test("resolveWalletRef: dua wallet tanpa yang aktif -> error (tidak menebak)", () => {
  const r = resolveWalletRef(["x"], [W("a", "TESTNET"), W("b", "MAINNET")], null);
  assert.ok("error" in r && /\/wallets use/.test(r.error));
});
test("resolveWalletRef: #n eksplisit, di luar jangkauan ditolak", () => {
  const ws = [W("a", "TESTNET"), W("b", "MAINNET")];
  assert.deepEqual(resolveWalletRef(["#2", "dry"], ws, "a"), { idx: 1, rest: ["dry"] });
  assert.ok("error" in resolveWalletRef(["#3"], ws, "a"));
  assert.ok("error" in resolveWalletRef(["#0"], ws, "a"));
});
test("resolveWalletRef: nama env memilih wallet env itu; bila banyak, aktif yang cocok atau minta #n", () => {
  const ws = [W("a", "TESTNET"), W("b", "MAINNET"), W("c", "TESTNET")];
  assert.deepEqual(resolveWalletRef(["mainnet", "live"], ws, "a"), { idx: 1, rest: ["live"] });
  assert.deepEqual(resolveWalletRef(["testnet"], ws, "c"), { idx: 2, rest: [] });
  const amb = resolveWalletRef(["testnet"], ws, "b");
  assert.ok("error" in amb && /#1/.test(amb.error));
  assert.ok("error" in resolveWalletRef(["mainnet"], [W("a", "TESTNET")], "a"));
});

test("matchPrefix", () => {
  const ids = ["cmabc12345xyz", "cmabc99999xyz", "cmzzz00000xyz"];
  assert.deepEqual(matchPrefix(ids, "cmzzz0"), { id: "cmzzz00000xyz" });
  assert.ok("error" in matchPrefix(ids, "cmabc"));
  assert.ok("error" in matchPrefix(ids, "cmabc1".slice(0, 5)));
  assert.deepEqual(matchPrefix(ids, "cmabc1"), { id: "cmabc12345xyz" });
  assert.ok("error" in matchPrefix(ids, "nope00"));
});

test("looksLikePrivateKey", () => {
  const k = "ab".repeat(32);
  assert.equal(looksLikePrivateKey(`0x${k}`), true);
  assert.equal(looksLikePrivateKey(`kunci saya ${k} tolong`), true);
  assert.equal(looksLikePrivateKey("0x" + "ab".repeat(20)), false); // alamat 40 hex
  assert.equal(looksLikePrivateKey("ab".repeat(33)), false); // lebih panjang dari 64 hex
});

test("isAddress", () => {
  assert.equal(isAddress("0x" + "a".repeat(40)), true);
  assert.equal(isAddress("0x" + "a".repeat(39)), false);
  assert.equal(isAddress(undefined), false);
});

test("chunkText: tiap potongan <= batas, isi tidak hilang", () => {
  const text = Array.from({ length: 900 }, (_, i) => `baris ${i}`).join("\n");
  const parts = chunkText(text, 4000);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= 4000);
  assert.equal(parts.join("\n"), text);
  const noNewline = "x".repeat(9000);
  const p2 = chunkText(noNewline, 4000);
  for (const p of p2) assert.ok(p.length <= 4000);
  assert.equal(p2.join(""), noNewline);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, isAddress, looksLikePrivateKey, matchPrefix, parseCommand, splitEnvArg } from "../src/telegram/parse";

test("parseCommand dasar, huruf besar, dan @bot", () => {
  assert.deepEqual(parseCommand("/Status  testnet", "MeridianBot"), { cmd: "status", args: ["testnet"] });
  assert.deepEqual(parseCommand("/mode@MeridianBot mainnet live", "MeridianBot"), { cmd: "mode", args: ["mainnet", "live"] });
  assert.equal(parseCommand("/mode@BotLain live", "MeridianBot"), null);
  assert.equal(parseCommand("halo"), null);
  assert.equal(parseCommand("/bad-cmd"), null);
});

test("splitEnvArg: env eksplisit, satu akun, nol akun, dua akun tanpa env", () => {
  assert.deepEqual(splitEnvArg(["mainnet", "x"], ["TESTNET"]), { env: "MAINNET", rest: ["x"] });
  assert.deepEqual(splitEnvArg(["risk.maxLeverage", "3"], ["TESTNET"]), { env: "TESTNET", rest: ["risk.maxLeverage", "3"] });
  assert.ok(splitEnvArg([], []).error);
  const two = splitEnvArg(["risk.maxLeverage", "3"], ["TESTNET", "MAINNET"]);
  assert.ok(two.error && !two.env, "tidak boleh menebak env bila ada dua akun");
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

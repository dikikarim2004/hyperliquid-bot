import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptSecret, encryptSecret } from "../src/crypto";
import { DEFAULT_CONFIG, deepMerge, resolveConfig } from "../src/accountConfig";

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

test("enkripsi AES-256-GCM bolak-balik", () => {
  const blob = encryptSecret("0xdeadbeef", KEY);
  assert.match(blob, /^v1:/);
  assert.equal(decryptSecret(blob, KEY), "0xdeadbeef");
});

test("ciphertext yang diubah ditolak (autentikasi GCM)", () => {
  const blob = encryptSecret("rahasia", KEY);
  const parts = blob.split(":");
  const bad = Buffer.from(parts[3], "base64");
  bad[0] ^= 0xff;
  parts[3] = bad.toString("base64");
  assert.throws(() => decryptSecret(parts.join(":"), KEY));
});

test("key salah / format salah ditolak", () => {
  assert.throws(() => encryptSecret("x", "abc"));
  const blob = encryptSecret("x", KEY);
  assert.throws(() => decryptSecret(blob, "11".repeat(32)));
});

test("resolveConfig: default + patch parsial (deep merge)", () => {
  const c = resolveConfig({ risk: { maxLeverage: 5 }, exits: { trailing: { dropPct: 2 } } });
  assert.equal(c.risk.maxLeverage, 5);
  assert.equal(c.risk.riskPerTradePct, DEFAULT_CONFIG.risk.riskPerTradePct);
  assert.equal(c.exits.trailing.dropPct, 2);
  assert.equal(c.exits.trailing.triggerPct, DEFAULT_CONFIG.exits.trailing.triggerPct);
  assert.deepEqual(resolveConfig(null), DEFAULT_CONFIG);
});

test("deepMerge tidak memutasi default", () => {
  const before = JSON.stringify(DEFAULT_CONFIG);
  deepMerge(DEFAULT_CONFIG, { risk: { maxLeverage: 9 } });
  assert.equal(JSON.stringify(DEFAULT_CONFIG), before);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { computeLive, effectiveNotionalCap, isRealPosition, liveBlocker } from "../src/rules/liveness";

const base = { dryRun: false, agentVerified: true, env: "TESTNET" as const, allowMainnetLive: false, userMainnetAllowed: false };

test("computeLive: dry-run atau belum terverifikasi tidak pernah live", () => {
  assert.equal(computeLive({ ...base, dryRun: true }), false);
  assert.equal(computeLive({ ...base, agentVerified: false }), false);
});
test("computeLive: testnet live tidak butuh flag/allowlist mainnet", () => {
  assert.equal(computeLive(base), true);
});
test("computeLive: mainnet butuh flag global DAN allowlist user", () => {
  const m = { ...base, env: "MAINNET" as const };
  assert.equal(computeLive(m), false);
  assert.equal(computeLive({ ...m, allowMainnetLive: true }), false);
  assert.equal(computeLive({ ...m, userMainnetAllowed: true }), false);
  assert.equal(computeLive({ ...m, allowMainnetLive: true, userMainnetAllowed: true }), true);
});
test("liveBlocker: alasan & status sesuai", () => {
  assert.equal(liveBlocker({ ...base, agentVerified: false })!.status, 409);
  const m = { ...base, env: "MAINNET" as const };
  assert.equal(liveBlocker(m)!.status, 403);
  assert.match(liveBlocker(m)!.error, /ALLOW_MAINNET_LIVE/);
  assert.match(liveBlocker({ ...m, allowMainnetLive: true })!.error, /allowlist/);
  assert.equal(liveBlocker({ ...m, allowMainnetLive: true, userMainnetAllowed: true }), null);
  assert.equal(liveBlocker(base), null);
});
test("isRealPosition", () => {
  assert.equal(isRealPosition({ simulated: false }), true);
  assert.equal(isRealPosition({ simulated: true }), false);
});
test("effectiveNotionalCap: hanya mainnet yang dibatasi tambahan; 0 = nonaktif", () => {
  assert.equal(effectiveNotionalCap("MAINNET", 200, 50), 50);
  assert.equal(effectiveNotionalCap("MAINNET", 30, 50), 30);
  assert.equal(effectiveNotionalCap("MAINNET", 200, 0), 200);
  assert.equal(effectiveNotionalCap("TESTNET", 200, 50), 200);
});

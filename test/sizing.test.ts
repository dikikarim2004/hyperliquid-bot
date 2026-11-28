import { test } from "node:test";
import assert from "node:assert/strict";
import { computeNotional } from "../src/sizing";

const base = { equityUsd: 1000, availableUsd: 1000, riskPerTradePct: 1, slPct: 3, leverage: 3, maxPositionNotionalUsd: 10_000, minOrderNotionalUsd: 11 };

test("sizing berbasis risiko: 1% dari 1000 = $10 risiko / 3% SL = $333.33 notional", () => {
  const r = computeNotional(base);
  assert.ok(Math.abs(r.notionalUsd - 333.3333) < 0.01);
  assert.ok(Math.abs(r.marginUsd - 111.1111) < 0.01);
});

test("dibatasi maxPositionNotionalUsd", () => {
  const r = computeNotional({ ...base, maxPositionNotionalUsd: 100 });
  assert.equal(r.notionalUsd, 100);
});

test("dibatasi saldo tersedia x leverage x 0.95", () => {
  const r = computeNotional({ ...base, availableUsd: 50 });
  assert.ok(Math.abs(r.notionalUsd - 142.5) < 1e-9);
});

test("di bawah minimum notional -> 0", () => {
  const r = computeNotional({ ...base, equityUsd: 20 });
  assert.equal(r.notionalUsd, 0);
  assert.equal(r.reason, "below_min_notional");
});

test("slPct 0 ditolak", () => {
  assert.equal(computeNotional({ ...base, slPct: 0 }).notionalUsd, 0);
});

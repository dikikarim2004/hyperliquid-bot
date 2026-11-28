import { test } from "node:test";
import assert from "node:assert/strict";
import { median, nudgeMax, nudgeMin } from "../src/learning/evolve";
import { classifyOutcome } from "../src/learning/lessons-pure";

test("median", () => { assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2, 3, 4]), 2.5); });

test("nudgeMin naik maksimal 20%", () => {
  const r = nudgeMin(100, [1000, 1200], [10, 20]);
  assert.equal(r, 120);
});
test("nudgeMin tidak berubah bila data kurang atau pemenang di bawah threshold", () => {
  assert.equal(nudgeMin(100, [1000], [10, 20]), 100);
  assert.equal(nudgeMin(100, [50, 60], [10, 20]), 100);
});
test("nudgeMax turun maksimal 20%", () => {
  const r = nudgeMax(1, [0.1, 0.2], [0.9, 1.1]);
  assert.equal(r, 0.8);
});
test("classifyOutcome", () => {
  assert.equal(classifyOutcome(2, 3), "good");
  assert.equal(classifyOutcome(0, 3), "neutral");
  assert.equal(classifyOutcome(-1, 3), "poor");
  assert.equal(classifyOutcome(-3, 3), "bad");
});

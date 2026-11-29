import { test } from "node:test";
import assert from "node:assert/strict";
import { allow, type CounterStore } from "../src/telegram/ratelimit";

const fake = (): CounterStore => {
  const m = new Map<string, number>();
  return { async incr(k) { const n = (m.get(k) ?? 0) + 1; m.set(k, n); return n; } };
};

test("batas per jendela, lalu reset di jendela berikutnya", async () => {
  const s = fake();
  const t0 = 60_000 * 10;
  const res: boolean[] = [];
  for (let i = 0; i < 4; i++) res.push(await allow(s, "u1", 3, 60, t0 + i));
  assert.deepEqual(res, [true, true, true, false]);
  assert.equal(await allow(s, "u1", 3, 60, t0 + 61_000), true);
});
test("kunci berbeda tidak saling mempengaruhi", async () => {
  const s = fake();
  assert.equal(await allow(s, "a", 1, 60, 1000), true);
  assert.equal(await allow(s, "b", 1, 60, 1000), true);
  assert.equal(await allow(s, "a", 1, 60, 1000), false);
});

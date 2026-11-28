import { test } from "node:test";
import assert from "node:assert/strict";
import { atr, ema, rsi, sma, summarize, volumeRatio } from "../src/indicators";
import type { Candle } from "../src/types";

test("sma & ema", () => {
  assert.equal(sma([1, 2, 3, 4, 5], 5), 3);
  assert.equal(ema([1, 2, 3], 5), null);
  // seri konstan -> EMA = konstanta
  assert.ok(Math.abs(ema(Array(30).fill(7), 10)! - 7) < 1e-9);
});

test("rsi: naik terus = 100, turun terus = 0", () => {
  const up = Array.from({ length: 30 }, (_, i) => i + 1);
  const down = Array.from({ length: 30 }, (_, i) => 100 - i);
  assert.equal(rsi(up, 14), 100);
  assert.equal(rsi(down, 14), 0);
  assert.equal(rsi([1, 2, 3], 14), null);
});

const candles = (n: number, f: (i: number) => number): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ t: i, o: f(i), h: f(i) + 1, l: f(i) - 1, c: f(i), v: 10 }));

test("atr pada candle dengan range 2 dan close datar = 2", () => {
  const a = atr(candles(30, () => 100), 14);
  assert.ok(a !== null && Math.abs(a - 2) < 1e-9);
});

test("volumeRatio", () => {
  const cs = candles(25, () => 100);
  cs[cs.length - 1].v = 30;
  assert.equal(volumeRatio(cs, 20), 3);
});

test("summarize: tren naik", () => {
  const s = summarize(candles(80, (i) => 100 + i));
  assert.ok(s);
  assert.equal(s!.trend, "up");
  assert.ok(s!.changeLast10Pct! > 0);
});

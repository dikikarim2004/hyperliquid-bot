import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateExit, pnlPctOf, type ExitConfig, type ExitState } from "../src/rules/exits";

const cfg: ExitConfig = {
  stopLossPct: 3, takeProfitPct: 0,
  trailing: { enabled: true, triggerPct: 3, dropPct: 1.5 },
  maxHoldHours: 24, minLiqDistancePct: 4, maxAdverseFundingPerHour: 0.0005,
};
const mk = (over: Partial<ExitState> = {}): ExitState => ({
  side: "LONG", entryPx: 100, openedAtMs: 0, slPct: 3, peakPnlPct: 0, pendingPeakPnlPct: null, trailingActive: false, ...over,
});

test("pnlPctOf long & short", () => {
  assert.equal(pnlPctOf("LONG", 100, 105), 5);
  assert.equal(pnlPctOf("SHORT", 100, 105), -5);
  assert.equal(pnlPctOf("SHORT", 100, 95), 5);
});

test("stop loss long", () => {
  const d = evaluateExit(mk(), cfg, { markPx: 96.9, nowMs: 1000 });
  assert.equal(d.action, "CLOSE");
  assert.match(d.reason!, /stop_loss/);
});

test("stop loss short", () => {
  const d = evaluateExit(mk({ side: "SHORT" }), cfg, { markPx: 103.1, nowMs: 1000 });
  assert.equal(d.action, "CLOSE");
});

test("hold di antara SL dan trigger", () => {
  const d = evaluateExit(mk(), cfg, { markPx: 101, nowMs: 1000 });
  assert.equal(d.action, "HOLD");
});

test("trailing: peak harus dikonfirmasi dua pembacaan berturut-turut", () => {
  let s = mk();
  // tick 1: pnl 4% -> baru pending, peak belum naik
  let d = evaluateExit(s, cfg, { markPx: 104, nowMs: 1000 });
  assert.equal(d.next.peakPnlPct, 0);
  assert.equal(d.next.pendingPeakPnlPct, 4);
  assert.equal(d.next.trailingActive, false);
  s = d.next;
  // tick 2: pnl 4.2% -> peak terkonfirmasi = min(4, 4.2) = 4, trailing aktif
  d = evaluateExit(s, cfg, { markPx: 104.2, nowMs: 2000 });
  assert.equal(d.next.peakPnlPct, 4);
  assert.equal(d.next.trailingActive, true);
  assert.equal(d.action, "HOLD");
  s = d.next;
  // tick 3: turun ke 2.4% (peak 4 - drop 1.5 = 2.5) -> CLOSE
  d = evaluateExit(s, cfg, { markPx: 102.4, nowMs: 3000 });
  assert.equal(d.action, "CLOSE");
  assert.match(d.reason!, /trailing_tp/);
});

test("lonjakan sesaat (spike) tidak mengunci peak", () => {
  let s = mk();
  let d = evaluateExit(s, cfg, { markPx: 110, nowMs: 1000 }); // spike 10% -> pending
  s = d.next;
  d = evaluateExit(s, cfg, { markPx: 100.5, nowMs: 2000 }); // kembali turun -> pending dibuang
  // peak terkonfirmasi = min(10, 0.5) = 0.5, bukan 10: spike tidak pernah mengunci peak
  assert.ok(d.next.peakPnlPct <= 0.5 + 1e-9);
  assert.equal(d.next.trailingActive, false);
});

test("hard take profit bila diaktifkan", () => {
  const d = evaluateExit(mk(), { ...cfg, takeProfitPct: 8 }, { markPx: 108.5, nowMs: 1000 });
  assert.equal(d.action, "CLOSE");
  assert.match(d.reason!, /take_profit/);
});

test("jarak likuidasi", () => {
  const d = evaluateExit(mk(), cfg, { markPx: 100, nowMs: 1000, liqPx: 97 });
  assert.equal(d.action, "CLOSE");
  assert.match(d.reason!, /liq_distance/);
});

test("funding merugikan: long saat funding positif tinggi; short saat funding negatif tinggi", () => {
  assert.equal(evaluateExit(mk(), cfg, { markPx: 100, nowMs: 1, fundingPerHour: 0.0006 }).action, "CLOSE");
  assert.equal(evaluateExit(mk(), cfg, { markPx: 100, nowMs: 1, fundingPerHour: -0.0006 }).action, "HOLD");
  assert.equal(evaluateExit(mk({ side: "SHORT" }), cfg, { markPx: 100, nowMs: 1, fundingPerHour: -0.0006 }).action, "CLOSE");
});

test("batas waktu tahan", () => {
  const d = evaluateExit(mk(), cfg, { markPx: 100, nowMs: 24 * 3600_000 });
  assert.equal(d.action, "CLOSE");
  assert.match(d.reason!, /max_hold/);
});

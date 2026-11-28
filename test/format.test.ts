import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPrice, formatSize, isValidPrice, priceWithinBand, slippagePrice, stripZeros } from "../src/hl/format";

test("stripZeros", () => {
  assert.equal(stripZeros("1.2300"), "1.23");
  assert.equal(stripZeros("10.000"), "10");
  assert.equal(stripZeros("100"), "100");
});

test("contoh dari docs: 1234.5 valid, 1234.56 tidak valid (perp, szDecimals 5)", () => {
  assert.equal(isValidPrice("1234.5", 5, "PERP"), true);
  assert.equal(isValidPrice("1234.56", 5, "PERP"), false);
});

test("contoh dari docs: 0.001234 valid, 0.0012345 tidak valid (perp, szDecimals 0)", () => {
  assert.equal(isValidPrice("0.001234", 0, "PERP"), true);
  assert.equal(isValidPrice("0.0012345", 0, "PERP"), false);
});

test("contoh dari docs: bilangan bulat selalu valid (123456)", () => {
  assert.equal(isValidPrice("123456", 5, "PERP"), true);
});

test("contoh dari docs: szDecimals=1 -> 0.01234 valid, 0.012345 tidak (perp)", () => {
  assert.equal(isValidPrice("0.01234", 1, "PERP"), true);
  assert.equal(isValidPrice("0.012345", 1, "PERP"), false);
});

test("spot: 0.0001234 valid jika szDecimals 0 atau 1", () => {
  assert.equal(isValidPrice("0.0001234", 0, "SPOT"), true);
  assert.equal(isValidPrice("0.0001234", 1, "SPOT"), true);
});

test("formatPrice selalu menghasilkan harga yang lolos isValidPrice", () => {
  const samples = [1234.56789, 0.00123456, 98765.4321, 123456.78, 5.123456789, 0.5, 42, 0.000012345];
  for (const market of ["PERP", "SPOT"] as const) {
    for (const szDec of [0, 1, 2, 3, 5]) {
      for (const px of samples) {
        let out: string;
        try { out = formatPrice(px, szDec, market); } catch { continue; }
        assert.equal(isValidPrice(out, szDec, market), true, `${px} szDec=${szDec} ${market} -> ${out}`);
      }
    }
  }
});

test("formatPrice menolak harga yang menjadi 0", () => {
  assert.throws(() => formatPrice(0.0000001, 5, "PERP"));
});

test("formatSize membulatkan ke bawah", () => {
  assert.equal(formatSize(0.123456, 4), "0.1234");
  assert.equal(formatSize(1.9999, 2), "1.99");
  assert.equal(formatSize(5, 0), "5");
  assert.throws(() => formatSize(0.00001, 3));
});

test("slippagePrice & priceWithinBand", () => {
  assert.ok(Math.abs(slippagePrice(true, 100, 0.5) - 100.5) < 1e-9);
  assert.ok(Math.abs(slippagePrice(false, 100, 0.5) - 99.5) < 1e-9);
  assert.equal(priceWithinBand("100.4", 100, 0.5), true);
  assert.equal(priceWithinBand("102", 100, 0.5), false);
});

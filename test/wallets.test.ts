import { test } from "node:test";
import assert from "node:assert/strict";
import { isHexAddress, normalizeAddress, parsePrivateKey, redactSecrets, shortAddr } from "../src/rules/wallets";
import { walletKeyboard, walletMenuText, walletTag } from "../src/telegram/menu";

const K = "ab".repeat(32);

test("parsePrivateKey: hanya 64 hex utuh; dinormalkan ke 0x + huruf kecil", () => {
  assert.equal(parsePrivateKey(`0x${K}`), `0x${K}`);
  assert.equal(parsePrivateKey(`  ${K.toUpperCase()}\n`), `0x${K}`);
  assert.equal(parsePrivateKey(`kunci ${K}`), null);
  assert.equal(parsePrivateKey(`0x${K}00`), null);
  assert.equal(parsePrivateKey("0x" + "a".repeat(40)), null); // alamat, bukan kunci
  assert.equal(parsePrivateKey(""), null);
});

test("redactSecrets menyamarkan 64-hex (dengan/tanpa 0x) di tengah teks", () => {
  const out = redactSecrets(`gagal untuk 0x${K} dan ${K.toUpperCase()} selesai`);
  assert.ok(!out.includes(K) && !out.includes(K.toUpperCase()));
  assert.match(out, /\[disamarkan\].*\[disamarkan\]/);
  assert.equal(redactSecrets("alamat 0x" + "a".repeat(40)), "alamat 0x" + "a".repeat(40)); // alamat tidak disamarkan
});

test("alamat: normalisasi & validasi & ringkas", () => {
  assert.equal(normalizeAddress(" 0xABCDEF "), "0xabcdef");
  assert.equal(isHexAddress("0x" + "a".repeat(40)), true);
  assert.equal(isHexAddress("0x" + "a".repeat(41)), false);
  assert.equal(isHexAddress(undefined), false);
  assert.equal(shortAddr("0x" + "1".repeat(40)), "0x1111…1111");
});

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: "c" + String(i).padStart(24, "0"), env: (i % 2 ? "MAINNET" : "TESTNET") as "TESTNET" | "MAINNET",
  masterAddress: "0x" + String(i).repeat(40).slice(0, 40), label: i === 0 ? "utama" : null,
  agentVerified: i !== 1, active: i === 0, modeText: "dry-run",
}));

test("menu: menandai wallet AKTIF, membedakan dari auto-trading, dan menyebut nomor", () => {
  const ws = mk(3);
  const t = walletMenuText(ws, ws[1].id);
  assert.match(t, /#2 MAINNET .*\[AKTIF\]/);
  assert.equal((t.match(/\[AKTIF\]/g) ?? []).length, 1);
  assert.match(t, /auto-trading: berjalan/);
  assert.match(t, /BELUM terverifikasi/);
  assert.match(walletMenuText([], null), /belum ada wallet/);
});

test("keyboard: tombol Pilih hanya untuk wallet non-aktif, selalu ada import; callback_data <= 64 byte", () => {
  const ws = mk(10);
  const kb = walletKeyboard(ws, ws[0].id);
  const flat = kb.flat();
  assert.equal(kb.length, 9 + 1); // 9 wallet non-aktif + baris import
  assert.ok(flat.some((b) => b.callback_data === "wi:t") && flat.some((b) => b.callback_data === "wi:m"));
  assert.ok(!flat.some((b) => b.callback_data === `wu:${ws[0].id}`));
  for (const b of flat) assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64 && b.callback_data.length >= 1);
  assert.equal(walletTag(2, ws[1]), `#2 MAINNET ${shortAddr(ws[1].masterAddress)}`);
});

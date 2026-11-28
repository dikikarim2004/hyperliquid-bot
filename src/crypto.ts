import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Enkripsi AES-256-GCM untuk private key API wallet. Format: v1:<iv>:<tag>:<ciphertext> (base64).
function keyFromHex(hex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("ENCRYPTION_KEY harus 64 karakter hex (32 byte)");
  return Buffer.from(hex, "hex");
}

export function encryptSecret(plain: string, keyHex: string): string {
  const key = keyFromHex(keyHex);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const tag = c.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

export function decryptSecret(blob: string, keyHex: string): string {
  const [v, iv, tag, ct] = blob.split(":");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("format ciphertext tidak dikenal");
  const d = createDecipheriv("aes-256-gcm", keyFromHex(keyHex), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM. Çıktı: iv(12) | tag(16) | ciphertext. Anahtar: ENCRYPTION_KEY (32 byte, base64). */
function key(): Buffer {
  const k = Buffer.from(process.env.ENCRYPTION_KEY ?? "", "base64");
  if (k.length !== 32) throw new Error("ENCRYPTION_KEY 32 byte (base64) olmalı");
  return k;
}

export function encryptJson(value: unknown, k: Buffer = key()): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function decryptJson<T = unknown>(blob: Uint8Array, k: Buffer = key()): T {
  const b = Buffer.from(blob);
  const d = createDecipheriv("aes-256-gcm", k, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  const pt = Buffer.concat([d.update(b.subarray(28)), d.final()]);
  return JSON.parse(pt.toString("utf8")) as T;
}

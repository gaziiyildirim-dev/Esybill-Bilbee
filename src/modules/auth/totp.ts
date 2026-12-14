import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(b: Uint8Array): string {
  let bits = 0, v = 0, out = "";
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += A[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A[(v << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const out: number[] = []; let bits = 0, v = 0;
  for (const c of s.replace(/[\s=-]/g, "").toUpperCase()) { const i = A.indexOf(c); if (i < 0) throw new Error("base32"); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(randomBytes(20)); // 160 bit

/** RFC 6238 (HMAC-SHA1, 30 sn, 6 hane). */
export function hotp(secret: string, counter: number, digits = 6): string {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1]! & 15;
  const code = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(code % 10 ** digits).padStart(digits, "0");
}
export const stepOf = (nowMs: number) => Math.floor(nowMs / 30000);

/** ±1 adım toleransı; lastStep ≤ olan adımlar reddedilir (aynı kodun yeniden kullanımı yok). Başarıda kabul edilen adımı döndürür. */
export function verifyTotp(secret: string, input: string, nowMs: number, lastStep?: number | null): number | null {
  const code = input.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const cur = stepOf(nowMs);
  let hit: number | null = null;
  for (const st of [cur - 1, cur, cur + 1]) {
    const exp = Buffer.from(hotp(secret, st)), got = Buffer.from(code);
    if (timingSafeEqual(exp, got) && hit === null && (lastStep == null || st > lastStep)) hit = st;
  }
  return hit;
}

export const otpauthUri = (secret: string, account: string, issuer = "saas-erp") =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

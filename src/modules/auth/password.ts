import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/** scrypt (Node yerleşik, bağımlılık yok). Biçim: scrypt$N$r$p$saltB64$hashB64. */
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64;
const kdf = (pw: string, salt: Buffer, n: number, r: number, p: number, len: number) =>
  new Promise<Buffer>((res, rej) => scrypt(pw.normalize("NFKC"), salt, len, { N: n, r, p, maxmem: 128 * n * r * 2 } as ScryptOptions, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await kdf(pw, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${h.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const parts = (stored ?? DUMMY).split("$");
  const ok = parts[0] === "scrypt" && parts.length === 6;
  const [, n, r, p, salt, hash] = ok ? parts : DUMMY.split("$");
  const want = Buffer.from(hash!, "base64");
  const got = await kdf(pw, Buffer.from(salt!, "base64"), Number(n), Number(r), Number(p), want.length);
  return timingSafeEqual(got, want) && !!stored && ok; // kullanıcı yoksa yine aynı iş yükü (zamanlama farkı yok)
}
// Kullanıcı bulunamadığında karşılaştırma maliyetini eşitlemek için sabit sahte özet.
const DUMMY = `scrypt$${N}$${R}$${P}$${Buffer.alloc(16, 7).toString("base64")}$${Buffer.alloc(KEYLEN, 9).toString("base64")}`;

const COMMON = new Set(["password", "passwort", "12345678", "123456789", "1234567890", "qwertyuiop", "11111111", "iloveyou", "letmein123", "administrator", "welcome123", "sifre12345"]);
/** Basit ama anlamlı kural: ≥10 karakter, ≤128, yaygın/e-postayı içeren parola değil, tek karakter tekrarı değil. */
export function passwordProblem(pw: string, email?: string): "short" | "long" | "weak" | null {
  if (pw.length < 10) return "short";
  if (pw.length > 128) return "long";
  const l = pw.toLowerCase();
  if (COMMON.has(l) || /^(.)\1+$/.test(pw)) return "weak";
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && l.includes(local)) return "weak";
  return null;
}

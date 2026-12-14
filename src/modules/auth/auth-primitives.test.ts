import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "./password";
import { base32Decode, base32Encode, hotp, otpauthUri, stepOf, verifyTotp } from "./totp";

describe("parola", () => {
  it("doğru parola doğrulanır, yanlış/boş/bozuk özet reddedilir", async () => {
    const h = await hashPassword("Correct Horse 42!");
    expect(h.startsWith("scrypt$32768$8$1$")).toBe(true);
    expect(await verifyPassword("Correct Horse 42!", h)).toBe(true);
    expect(await verifyPassword("Correct Horse 43!", h)).toBe(false);
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  }, 20000);
  it("her özet farklı tuz kullanır; Unicode normalizasyonu", async () => {
    const [a, b] = await Promise.all([hashPassword("Müller-Straße 2026"), hashPassword("Müller-Straße 2026")]);
    expect(a).not.toBe(b);
    expect(await verifyPassword("Müller-Straße 2026", a)).toBe(true); // NFC ≡ NFD
  }, 20000);
  it("politika", () => {
    expect(passwordProblem("kisa")).toBe("short");
    expect(passwordProblem("a".repeat(129))).toBe("long");
    expect(passwordProblem("password")).toBe("short");
    expect(passwordProblem("1234567890")).toBe("weak");
    expect(passwordProblem("aaaaaaaaaaaa")).toBe("weak");
    expect(passwordProblem("maxmustermann99", "max.mustermann@x.de")).toBeNull(); // yerel kısım "max.mustermann" parolada geçmiyor
    expect(passwordProblem("xxmax.mustermannxx", "max.mustermann@x.de")).toBe("weak");
    expect(passwordProblem("Tr0ub4dor&3xyz")).toBeNull();
  });
});

describe("TOTP (RFC 6238)", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  it("RFC 6238 test vektörü (T=59 → 287082)", () => expect(hotp(secret, Math.floor(59 / 30))).toBe("287082"));
  it("RFC vektörleri: T=1111111109 → 081804, T=2000000000 → 279037", () => {
    expect(hotp(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(hotp(secret, Math.floor(2000000000 / 30))).toBe("279037");
  });
  it("base32 gidiş-dönüş", () => { const b = Buffer.from([1, 2, 3, 250, 251, 0, 9]); expect(base32Decode(base32Encode(b)).equals(b)).toBe(true); });
  it("±1 adım kabul; ±2 reddedilir; hatalı biçim reddedilir", () => {
    const now = 1_700_000_000_000, st = stepOf(now);
    expect(verifyTotp(secret, hotp(secret, st), now)).toBe(st);
    expect(verifyTotp(secret, hotp(secret, st - 1), now)).toBe(st - 1);
    expect(verifyTotp(secret, hotp(secret, st + 1), now)).toBe(st + 1);
    expect(verifyTotp(secret, hotp(secret, st - 2), now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
    expect(verifyTotp(secret, ` ${hotp(secret, st).slice(0, 3)} ${hotp(secret, st).slice(3)} `, now)).toBe(st); // boşluklu girdi
  });
  it("aynı adım ikinci kez kullanılamaz (replay)", () => {
    const now = 1_700_000_000_000, st = stepOf(now);
    expect(verifyTotp(secret, hotp(secret, st), now, st)).toBeNull();
    expect(verifyTotp(secret, hotp(secret, st), now, st - 1)).toBe(st);
  });
  it("otpauth URI", () => expect(otpauthUri("ABC", "a@b.de")).toBe("otpauth://totp/saas-erp:a%40b.de?secret=ABC&issuer=saas-erp&algorithm=SHA1&digits=6&period=30"));
});

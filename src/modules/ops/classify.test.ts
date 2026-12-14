import { describe, expect, it } from "vitest";
import { backoffMs, classifyError, MAX_ATTEMPTS, sanitizeMessage } from "./classify";

describe("teşhis", () => {
  it.each([
    ["Request failed with status 401 Unauthorized", "AUTH"],
    ["invalid_grant: refresh token expired", "AUTH"],
    ["HTTP 429 Too Many Requests", "RATE_LIMIT"],
    ["connect ECONNRESET 1.2.3.4:443", "NETWORK"],
    ["fetch failed", "NETWORK"],
    ["502 Bad Gateway", "NETWORK"],
    ["ZodError: required field missing", "DATA"],
    ["Unexpected token < in JSON", "DATA"],
    ["something odd", "UNKNOWN"],
  ])("%s → %s", (m, c) => expect(classifyError(m)).toBe(c));

  it("yalnızca geçici hatalarda otomatik deneme güvenli", () => {
    expect(MAX_ATTEMPTS.AUTH).toBe(0);
    expect(MAX_ATTEMPTS.DATA).toBe(0);
    expect(MAX_ATTEMPTS.NETWORK).toBeGreaterThan(0);
    expect(MAX_ATTEMPTS.UNKNOWN).toBe(1);
  });
  it("geri çekilme artar; rate-limit iki katı", () => {
    expect(backoffMs("NETWORK", 0)).toBeLessThan(backoffMs("NETWORK", 1));
    expect(backoffMs("NETWORK", 1)).toBeLessThan(backoffMs("NETWORK", 2));
    expect(backoffMs("RATE_LIMIT", 0)).toBe(2 * backoffMs("NETWORK", 0));
    expect(backoffMs("NETWORK", 99)).toBe(backoffMs("NETWORK", 2));
  });
  it("gizli bilgileri temizler", () => {
    const s = sanitizeMessage("GET https://shop.example/api?token=SECRET123 failed: Bearer abc.def-ghi user a.b@c.de key AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(s).not.toMatch(/SECRET123|abc\.def|a\.b@c\.de|AbCdEf/);
    expect(s).toContain("https://shop.example/api");
    expect(sanitizeMessage("x".repeat(1000)).length).toBeLessThanOrEqual(300);
  });
});

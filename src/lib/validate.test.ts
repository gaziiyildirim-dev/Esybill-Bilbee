import { describe, expect, it } from "vitest";
import { isShopDomain, isValidIban, isVatId } from "./validate";

describe("doğrulayıcılar", () => {
  it("IBAN mod-97", () => {
    expect(isValidIban("DE02 1203 0000 0000 2020 51")).toBe(true);
    expect(isValidIban("DE02120300000000202052")).toBe(false);
    expect(isValidIban("abc")).toBe(false);
  });
  it("USt-IdNr. ve Shop domain biçimi", () => {
    expect(isVatId("DE 123456789")).toBe(true);
    expect(isVatId("1234")).toBe(false);
    expect(isShopDomain("mein-shop.myshopify.com")).toBe(true);
    expect(isShopDomain("evil.com/x.myshopify.com")).toBe(false);
  });
});

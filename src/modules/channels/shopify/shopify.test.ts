import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyShopifyHmac } from "./hmac";
import { shopifyOrderToUnified } from "./mapper";
import { decimalToCents } from "../../invoicing/decimal";
import { buildDhlBody, type DhlCredentials } from "../../shipping/dhl/adapter";
import { toAlpha3 } from "../../shipping/dhl/countries";
import { encryptJson, decryptJson } from "../../core/crypto";

describe("decimalToCents", () => {
  it("float'sız çevirir", () => {
    expect(decimalToCents("19.99")).toBe(1999);
    expect(decimalToCents("0.1")).toBe(10);
    expect(decimalToCents("5")).toBe(500);
    expect(decimalToCents("-2.50")).toBe(-250);
    expect(decimalToCents("1.005")).toBe(101);
  });
  it("saçma girdiyi reddeder", () => expect(() => decimalToCents("abc")).toThrow());
});

describe("shopify hmac", () => {
  const body = '{"id":1}';
  const good = createHmac("sha256", "s3cret").update(body).digest("base64");
  it("doğru imza", () => expect(verifyShopifyHmac(body, good, "s3cret")).toBe(true));
  it("yanlış imza / secret / boş", () => {
    expect(verifyShopifyHmac(body, good, "baska")).toBe(false);
    expect(verifyShopifyHmac(body + " ", good, "s3cret")).toBe(false);
    expect(verifyShopifyHmac(body, null, "s3cret")).toBe(false);
  });
});

const payload = {
  id: 450789469, name: "#1001", created_at: "2026-12-01T10:00:00+01:00", currency: "EUR",
  email: "a@b.de", financial_status: "paid", taxes_included: true, total_price: "52.98",
  customer: { first_name: "Max", last_name: "Muster" },
  shipping_address: { name: "Max Muster", address1: "Hauptstr. 1", city: "Berlin", zip: "10115", country_code: "de" },
  shipping_lines: [{ price: "4.99", discounted_price: "4.99" }],
  line_items: [{ sku: "SKU-1", title: "Tasse", quantity: 2, price: "23.99", tax_lines: [{ rate: 0.19 }] }],
};

describe("shopify mapper", () => {
  it("UnifiedOrder üretir", () => {
    const u = shopifyOrderToUnified(payload);
    expect(u.externalId).toBe("450789469");
    expect(u.totalCents).toBe(5298);
    expect(u.shippingCents).toBe(499);
    expect(u.paid).toBe(true);
    expect(u.shippingAddress.country).toBe("DE");
    expect(u.items[0]).toMatchObject({ sku: "SKU-1", quantity: 2, unitGrossCents: 2399, taxRateBp: 1900 });
  });
  it("net fiyatı brüte çevirir", () => {
    const u = shopifyOrderToUnified({ ...payload, taxes_included: false });
    expect(u.items[0]!.unitGrossCents).toBe(2855); // 23.99 * 1.19 = 28.5481 → 2855
  });
});

describe("dhl", () => {
  const creds: DhlCredentials = {
    username: "u", password: "p", apiKey: "k", billingNumber: "33333333330101",
    shipper: { name: "Shop GmbH", line1: "Weg 1", postalCode: "10115", city: "Berlin", country: "DE" },
  };
  const to = { name: "Max", line1: "Hauptstr. 1", city: "Wien", postalCode: "1010", country: "AT" };

  it("ülke alpha-3", () => {
    expect(toAlpha3("de")).toBe("DEU");
    expect(() => toAlpha3("XX")).toThrow();
  });
  it("iç gönderi V01PAK", () => {
    const b: any = buildDhlBody({ orderRef: "SHO-1", to: { ...to, city: "Köln", postalCode: "50667", country: "DE" }, weightGrams: 800 }, creds);
    expect(b.shipments[0].product).toBe("V01PAK");
    expect(b.shipments[0].consignee.country).toBe("DEU");
    expect(b.shipments[0].customs).toBeUndefined();
  });
  it("AB içi → uluslararası ürün, gümrük yok", () => {
    const b: any = buildDhlBody({ orderRef: "SHO-2", to, weightGrams: 800 }, creds);
    expect(b.shipments[0].product).toBe("V53WPAK");
    expect(b.shipments[0].customs).toBeUndefined();
  });
  it("AB dışı gümrük kalemi olmadan hata, varsa customs ekler", () => {
    const ch = { ...to, country: "CH", city: "Zürich", postalCode: "8001" };
    expect(() => buildDhlBody({ orderRef: "SHO-3", to: ch, weightGrams: 500 }, creds)).toThrow(/customs_items/);
    const b: any = buildDhlBody(
      { orderRef: "SHO-3", to: ch, weightGrams: 500, customsItems: [{ description: "Tasse", hsCode: "69120083", originCountry: "DE", quantity: 2, valueCents: 4798 }] },
      creds,
    );
    expect(b.shipments[0].customs.items[0]).toMatchObject({ hsCode: "69120083", countryOfOrigin: "DEU" });
  });
});

describe("crypto", () => {
  const k = Buffer.alloc(32, 7);
  it("şifreler ve çözer, kurcalamayı yakalar", () => {
    const blob = encryptJson({ a: 1 }, k);
    expect(decryptJson(blob, k)).toEqual({ a: 1 });
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 1;
    expect(() => decryptJson(blob, k)).toThrow();
  });
});

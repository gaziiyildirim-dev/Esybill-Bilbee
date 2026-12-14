import { describe, expect, it } from "vitest";
import { wooOrderToUnified } from "./woocommerce/mapper";
import { amazonOrderToUnified } from "./amazon/mapper";
import { ebayOrderToUnified } from "./ebay/mapper";
import { verifyShopifyHmac } from "./shopify/hmac";
import { createHmac } from "node:crypto";

describe("WooCommerce", () => {
  const woo = {
    id: 727, status: "processing", currency: "EUR", date_created_gmt: "2026-12-01T10:00:00", total: "47.84", shipping_total: "4.20", shipping_tax: "0.80",
    billing: { first_name: "Max", last_name: "Muster", company: "Muster AG", address_1: "Hauptstr. 1", city: "Köln", postcode: "50667", country: "de", email: "m@x.de" },
    shipping: { first_name: "Max", last_name: "Muster", address_1: "Hauptstr. 1", city: "Köln", postcode: "50667", country: "DE" },
    meta_data: [{ key: "_billing_vat_id", value: "DE987654321" }],
    line_items: [{ sku: "SKU-1", name: "Tasse", quantity: 2, total: "36.00", total_tax: "6.84" }],
  };
  it("brüt/vergi oranı/kargo/vat id", () => {
    const u = wooOrderToUnified(woo);
    expect(u.items[0]).toMatchObject({ sku: "SKU-1", quantity: 2, unitGrossCents: 2142, taxRateBp: 1900 });
    expect(u.shippingCents).toBe(500);
    expect(u.items[0]!.unitGrossCents * 2 + u.shippingCents).toBe(u.totalCents);
    expect(u.customer.vatId).toBe("DE987654321");
    expect(u.shippingAddress.country).toBe("DE");
    expect(u.paid).toBe(true);
  });
  it("sıfır vergili satır → %0", () => {
    const u = wooOrderToUnified({ ...woo, line_items: [{ sku: "X", name: "N", quantity: 1, total: "10.00", total_tax: "0.00" }] });
    expect(u.items[0]!.taxRateBp).toBe(0);
  });
});

describe("Amazon", () => {
  it("Orders API v0", () => {
    const u = amazonOrderToUnified({
      order: { AmazonOrderId: "028-1234567-7654321", PurchaseDate: "2026-12-01T08:00:00Z", OrderStatus: "Unshipped", OrderTotal: { Amount: "30.98", CurrencyCode: "EUR" },
        ShippingAddress: { Name: "Erika Beispiel", AddressLine1: "Weg 2", City: "Berlin", PostalCode: "10115", CountryCode: "DE" } },
      items: [{ SellerSKU: "SKU-9", Title: "Lampe", QuantityOrdered: 1, ItemPrice: { Amount: "29.99" }, ItemTax: { Amount: "4.79" }, ShippingPrice: { Amount: "0.99" } }],
    });
    expect(u.items[0]).toMatchObject({ sku: "SKU-9", unitGrossCents: 2999, taxRateBp: 1900 });
    expect(u.shippingCents).toBe(99);
    expect(u.totalCents).toBe(3098);
    expect(u.channelType).toBe("AMAZON");
  });
});

describe("eBay", () => {
  it("Fulfillment API", () => {
    const u = ebayOrderToUnified({
      orderId: "12-34567-89012", creationDate: "2026-12-01T09:00:00.000Z", orderPaymentStatus: "PAID",
      pricingSummary: { total: { value: "25.99", currency: "EUR" }, deliveryCost: { value: "4.99" } },
      fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Max Muster", contactAddress: { addressLine1: "Weg 1", city: "Köln", postalCode: "50667", countryCode: "DE" } } } }],
      lineItems: [{ sku: "SKU-5", title: "Kappe", quantity: 1, total: { value: "21.00" }, taxes: [{ amount: { value: "3.35" } }] }],
    });
    expect(u.items[0]).toMatchObject({ unitGrossCents: 2100, taxRateBp: 1900 });
    expect(u.shippingCents).toBe(499);
    expect(u.paid).toBe(true);
  });
  it("hatalı veri reddedilir", () => expect(() => ebayOrderToUnified({ foo: 1 })).toThrow());
});

describe("HMAC (Woo aynı algoritma)", () => {
  it("doğru/yanlış imza", () => {
    const body = '{"id":1}', secret = "s3cret";
    const sig = createHmac("sha256", secret).update(body).digest("base64");
    expect(verifyShopifyHmac(body, sig, secret)).toBe(true);
    expect(verifyShopifyHmac(body + " ", sig, secret)).toBe(false);
  });
});

import { EbayAdapter } from "./ebay/adapter";
import { AmazonAdapter } from "./amazon/adapter";
const json = (b: unknown, ok = true, status = 200) => ({ ok, status, json: async () => b }) as Response;

describe("adaptörler (sahte HTTP)", () => {
  it("eBay: token + sayfalama", async () => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(String(url));
      if (String(url).includes("oauth2/token")) return json({ access_token: "T" });
      if (!String(url).includes("page2")) return json({ orders: [{ orderId: "1", creationDate: "2026-12-01T00:00:00Z", lineItems: [{ title: "x", quantity: 1, total: { value: "1.00" } }] }], next: "https://api.ebay.com/sell/fulfillment/v1/order?page2" });
      return json({ orders: [{ orderId: "2", creationDate: "2026-12-01T00:00:00Z", lineItems: [{ title: "y", quantity: 1, total: { value: "2.00" } }] }] });
    }) as unknown as typeof fetch;
    const o = await new EbayAdapter({ clientId: "a", clientSecret: "b", refreshToken: "c" }, f).fetchOrdersSince(new Date("2026-11-30"));
    expect(o.map((x) => x.externalId)).toEqual(["1", "2"]);
    expect(calls[1]).toContain("creationdate");
  });
  it("Amazon: siparişler + kalemler; hata kodu", async () => {
    const f = (async (url: string) => {
      const u = String(url);
      if (u.includes("auth/o2/token")) return json({ access_token: "T" });
      if (u.includes("orderItems")) return json({ payload: { OrderItems: [{ SellerSKU: "S", Title: "T", QuantityOrdered: 1, ItemPrice: { Amount: "11.90" }, ItemTax: { Amount: "1.90" } }] } });
      return json({ payload: { Orders: [{ AmazonOrderId: "A1", PurchaseDate: "2026-12-01T00:00:00Z", OrderTotal: { Amount: "11.90", CurrencyCode: "EUR" } }] } });
    }) as unknown as typeof fetch;
    const o = await new AmazonAdapter({ clientId: "a", clientSecret: "b", refreshToken: "c", marketplaceIds: ["A1PA6795UKMFR9"] }, f).fetchOrdersSince(new Date());
    expect(o[0]!.items[0]!.taxRateBp).toBe(1900);
    const bad = (async () => json({}, false, 401)) as unknown as typeof fetch;
    await expect(new AmazonAdapter({ clientId: "a", clientSecret: "b", refreshToken: "c", marketplaceIds: [] }, bad).fetchOrdersSince(new Date())).rejects.toThrow(/channel_auth/);
  });
});

import { shopwareOrderToUnified } from "./shopware/mapper";
describe("Shopware 6", () => {
  const base = (taxStatus: string) => ({
    id: "abc", orderNumber: "10001", orderDateTime: "2026-12-01T10:00:00.000+00:00", amountTotal: 119 + 5.95, taxStatus,
    shippingCosts: { totalPrice: taxStatus === "net" ? 5 : 5.95, calculatedTaxes: [{ tax: 0.95, taxRate: 19, price: 5.95 }] },
    currency: { isoCode: "EUR" },
    orderCustomer: { email: "a@x.de", firstName: "Anna", lastName: "Müller", company: "ACME", vatIds: ["DE123456789"] },
    billingAddress: { street: "Hauptstr. 1", zipcode: "10115", city: "Berlin", country: { iso: "de" } },
    deliveries: [{ shippingOrderAddress: { street: "Lager 2", zipcode: "20095", city: "Hamburg", country: { iso: "DE" } } }],
    transactions: [{ stateMachineState: { technicalName: "paid" } }],
    lineItems: [
      { type: "product", label: "Tasse", quantity: 2, unitPrice: taxStatus === "net" ? 50 : 59.5, payload: { productNumber: "TASSE-1" }, price: { calculatedTaxes: [{ tax: 19, taxRate: 19, price: 119 }] } },
      { type: "promotion", label: "Rabatt", quantity: 1, unitPrice: -5, price: null },
    ],
  });
  it("Brutto-Shop: nur Produkte, Cent-genau, bezahlt, Lieferadresse getrennt", () => {
    const u = shopwareOrderToUnified(base("gross"));
    expect(u.items).toEqual([{ sku: "TASSE-1", name: "Tasse", quantity: 2, unitGrossCents: 5950, taxRateBp: 1900 }]);
    expect(u.shippingCents).toBe(595);
    expect(u.totalCents).toBe(12495);
    expect(u.paid).toBe(true);
    expect(u.billingAddress.country).toBe("DE");
    expect(u.shippingAddress.city).toBe("Hamburg");
    expect(u.customer).toMatchObject({ name: "Anna Müller", company: "ACME", vatId: "DE123456789" });
  });
  it("Netto-Shop: Steuer wird aufgeschlagen", () => {
    const u = shopwareOrderToUnified(base("net"));
    expect(u.items[0]!.unitGrossCents).toBe(5950);
    expect(u.shippingCents).toBe(595);
  });
});

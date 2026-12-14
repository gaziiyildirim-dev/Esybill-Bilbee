import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { kauflandUnitsToUnified } from "./kaufland/mapper";
import { KauflandAdapter, kauflandSign } from "./kaufland/adapter";
import { ottoOrderToUnified } from "./otto/mapper";
import { OttoAdapter } from "./otto/adapter";
import { etsyReceiptToUnified } from "./etsy/mapper";
import { EtsyAdapter } from "./etsy/adapter";
import { etsyWriteBack, kauflandWriteBack, ottoWriteBack } from "./writeback";
import { snapRateBp } from "./common";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const addr = { first_name: "Ada", last_name: "Lovelace", street: "Weg", house_number: "5", postcode: "10115", city: "Berlin", country: "de" };
const unit = (id: string, over: Record<string, unknown> = {}) => ({ id_order_unit: id, id_order: "K1", status: "open", seller_sku: "SKU-A", price: 1190, revenue_net: 1000, shipping_price: 0, currency: "EUR", ts_created_iso: "2026-03-10T10:00:00Z", product: { title: "Tasse" }, order: { buyer: { email: "a@x.de" }, billing_address: addr, shipping_address: addr }, ...over });

describe("Kaufland", () => {
  it("Units je Bestellung gruppiert, gleiche SKU+Preis zusammengefasst, Storno ausgelassen, Steuersatz aus Brutto/Netto", () => {
    const [o, ...rest] = kauflandUnitsToUnified([unit("1"), unit("2"), unit("3", { status: "cancelled" }), unit("4", { seller_sku: "SKU-B", price: 535, revenue_net: 500, shipping_price: 490 })]);
    expect(rest).toHaveLength(0);
    expect(o).toMatchObject({ channelType: "KAUFLAND", externalId: "K1", shippingCents: 490, paid: true });
    expect(o!.items).toEqual([
      { sku: "SKU-A", name: "Tasse", quantity: 2, unitGrossCents: 1190, taxRateBp: 1900 },
      { sku: "SKU-B", name: "Tasse", quantity: 1, unitGrossCents: 535, taxRateBp: 700 },
    ]);
    expect(o!.totalCents).toBe(2 * 1190 + 535 + 490);
    expect(o!.shippingAddress).toMatchObject({ line1: "Weg 5", country: "DE" });
  });
  it("Signatur: HMAC über METHOD\\nURI\\nBODY\\nTS; Anfrage trägt Header und folgt keinen Redirects", async () => {
    expect(kauflandSign("GET", "https://x/y", "", 100, "s")).toBe(createHmac("sha256", "s").update("GET\nhttps://x/y\n\n100").digest("hex"));
    let seen: any;
    const a = new KauflandAdapter({ clientKey: "ck", secretKey: "sk" }, (async (u: string, i: any) => { seen = { u, i }; return json({ data: [unit("1")] }); }) as never);
    expect(await a.fetchOrdersSince(new Date("2026-03-01T00:00:00Z"))).toHaveLength(1);
    expect(seen.i.headers["shop-client-key"]).toBe("ck"); expect(seen.i.headers["shop-signature"]).toMatch(/^[0-9a-f]{64}$/); expect(seen.i.redirect).toBe("error");
    expect(seen.u).toContain("ts_created_from_iso=2026-03-01T00%3A00%3A00.000Z");
  });
  it("Versand: nur offene Units werden gemeldet", async () => {
    const calls: [string, string, any][] = [];
    const f = (async (u: string, i: any) => { calls.push([i.method, u, i.body]); return json(u.endsWith("/orders/K1") ? { data: { order_units: [{ id_order_unit: 1, status: "open" }, { id_order_unit: 2, status: "shipped" }] } } : {}); }) as never;
    await kauflandWriteBack({ clientKey: "a", secretKey: "b" }, f).markShipped("K1", "TRK", "DHL");
    expect(calls.filter((c) => c[0] === "PATCH")).toHaveLength(1);
    expect(calls[1]![1]).toBe("https://sellerapi.kaufland.com/v2/order-units/1/send"); expect(JSON.parse(calls[1]![2])).toEqual({ carrier_code: "DHL", tracking_numbers: "TRK" });
  });
  it("snapRateBp: bekannte Sätze, sonst Fallback", () => {
    expect([snapRateBp(1190, 1000), snapRateBp(1070, 1000), snapRateBp(1000, 1000), snapRateBp(1500, 1000), snapRateBp(1190, null)]).toEqual([1900, 700, 0, 1900, 1900]);
  });
});

describe("OTTO", () => {
  const order = { salesOrderId: "O-1", orderDate: "2026-03-10T09:00:00Z", invoiceAddress: { firstName: "Bo", lastName: "Li", street: "Str", houseNumber: "1", city: "Köln", zipCode: "50667", countryCode: "de" },
    lineItems: [{ sku: "S1", productTitle: "Lampe", itemValueGrossPrice: { amount: 19.99, currency: "EUR" }, vatRate: 19, fulfillmentStatus: "PROCESSABLE" }, { sku: "S1", productTitle: "Lampe", itemValueGrossPrice: { amount: 19.99, currency: "EUR" }, vatRate: 19 }, { sku: "S2", itemValueGrossPrice: { amount: 5, currency: "EUR" }, fulfillmentStatus: "CANCELLED_BY_PARTNER" }],
    initialDeliveryFees: [{ deliveryFeeAmount: { amount: 4.95, currency: "EUR" } }] };
  it("Stücke zusammengefasst, Stornierte ignoriert, Versand-Cent, Adresse", () => {
    const o = ottoOrderToUnified(order);
    expect(o.items).toEqual([{ sku: "S1", name: "Lampe", quantity: 2, unitGrossCents: 1999, taxRateBp: 1900 }]);
    expect(o).toMatchObject({ shippingCents: 495, totalCents: 2 * 1999 + 495, externalId: "O-1" });
    expect(o.shippingAddress).toMatchObject({ line1: "Str 1", country: "DE" });
  });
  it("Token + Seitenfolge nur über relative Links; Versandmeldung braucht shipFrom", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(u); if (u.includes("/v1/token")) return json({ access_token: "T" }); if (u.includes("page2")) return json({ resources: [] }); return json({ resources: [order], links: [{ rel: "next", href: "/v4/orders?page2" }] }); }) as never;
    expect(await new OttoAdapter({ username: "u", password: "p" }, f).fetchOrdersSince(new Date("2026-03-01"))).toHaveLength(1);
    expect(urls.filter((u) => u.includes("/v4/orders"))).toHaveLength(2);
    const evil = (async (u: string) => (u.includes("/v1/token") ? json({ access_token: "T" }) : json({ resources: [], links: [{ rel: "next", href: "https://evil.example/x" }] }))) as never;
    await new OttoAdapter({ username: "u", password: "p" }, evil).fetchOrdersSince(new Date());
    await expect(ottoWriteBack({ username: "u", password: "p" }, f).markShipped("O-1", "T", "DHL")).rejects.toMatchObject({ code: "channel_api" });
    const posts: any[] = [];
    const g = (async (u: string, i: any) => { if (u.includes("/v1/token")) return json({ access_token: "T" }); if (i.method === "POST") { posts.push(JSON.parse(i.body)); return json({}); } return json({ positionItems: [{ positionItemId: "P1" }] }); }) as never;
    await ottoWriteBack({ username: "u", password: "p", shipFrom: { city: "Berlin", zipCode: "10115", countryCode: "DE" } }, g).markShipped("O-1", "TRK", "DP");
    expect(posts[0]).toMatchObject({ trackingKey: { carrier: "DEUTSCHE_POST", trackingNumber: "TRK" }, positionItems: [{ positionItemId: "P1", salesOrderId: "O-1" }] });
  });
});

describe("Etsy", () => {
  const receipt = { receipt_id: 99, create_timestamp: 1773136800, name: "Eve", buyer_email: "e@x.de", first_line: "Gasse 3", city: "Wien", zip: "1010", country_iso: "at", is_paid: true, total_shipping_cost: { amount: 590, divisor: 100, currency_code: "EUR" }, transactions: [{ title: "Ring", sku: "", quantity: 2, listing_id: 7, price: { amount: 2500, divisor: 100, currency_code: "EUR" } }] };
  it("Beleg → Bestellung: Standard-Steuersatz, Platzhalter-SKU, Summe", () => {
    const o = etsyReceiptToUnified(receipt, 700);
    expect(o).toMatchObject({ channelType: "ETSY", externalId: "99", paid: true, shippingCents: 590, totalCents: 2 * 2500 + 590 });
    expect(o.items[0]).toEqual({ sku: "etsy-7", name: "Ring", quantity: 2, unitGrossCents: 2500, taxRateBp: 700 });
    expect(o.shippingAddress.country).toBe("AT");
  });
  it("Refresh-Token-Rotation wird gespeichert; Speicherfehler wird nicht verschluckt; Tracking-Aufruf", async () => {
    const saved: any[] = [];
    const f = (async (u: string) => (u.includes("/oauth/token") ? json({ access_token: "A", refresh_token: "NEW" }) : json({ results: [receipt] }))) as never;
    const a = new EtsyAdapter({ apiKey: "k", refreshToken: "OLD", shopId: "5" }, f, async (c) => { saved.push(c); });
    expect(await a.fetchOrdersSince(new Date())).toHaveLength(1);
    expect(saved).toEqual([{ apiKey: "k", refreshToken: "NEW", shopId: "5" }]);
    const bad = new EtsyAdapter({ apiKey: "k", refreshToken: "OLD", shopId: "5" }, f, async () => { throw new Error("db down"); });
    await expect(bad.fetchOrdersSince(new Date())).rejects.toThrow("db down");
    const calls: any[] = [];
    const g = (async (u: string, i: any) => { calls.push([u, i.body]); return u.includes("/oauth/token") ? json({ access_token: "A" }) : json({}); }) as never;
    await etsyWriteBack({ apiKey: "k", refreshToken: "R", shopId: "5" }, g).markShipped("99", "TRK", "DHL");
    expect(calls[1]![0]).toBe("https://api.etsy.com/v3/application/shops/5/receipts/99/tracking");
    expect(JSON.parse(calls[1]![1])).toEqual({ tracking_code: "TRK", carrier_name: "DHL", send_bcc: false });
  });
});

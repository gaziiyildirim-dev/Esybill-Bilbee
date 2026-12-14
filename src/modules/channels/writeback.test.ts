import { describe, expect, it } from "vitest";
import { ebayWriteBack, shopifyWriteBack, wooWriteBack } from "./writeback";

const res = (b: unknown, ok = true, status = 200) => ({ ok, status, json: async () => b }) as Response;
type Call = { url: string; init?: RequestInit };

describe("Shopify write-back", () => {
  it("SKU → inventoryItem → setQuantities (mutlak, negatif 0'a kırpılır)", async () => {
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init?.body));
      if (body.query.includes("inventoryItems")) return res({ data: { inventoryItems: { nodes: [{ id: "gid://shopify/InventoryItem/9" }] } } });
      return res({ data: { inventorySetQuantities: { userErrors: [] } } });
    }) as unknown as typeof fetch;
    await shopifyWriteBack("s.myshopify.com", { accessToken: "T", locationId: "55" }, f).pushStock("A-1", -3);
    const set = JSON.parse(String(calls[1]!.init!.body));
    expect(set.variables.i.quantities[0]).toEqual({ inventoryItemId: "gid://shopify/InventoryItem/9", locationId: "gid://shopify/Location/55", quantity: 0 });
    expect((calls[0]!.init!.headers as Record<string, string>)["x-shopify-access-token"]).toBe("T");
  });
  it("bilinmeyen SKU atlanır; userErrors hata verir", async () => {
    const none = (async () => res({ data: { inventoryItems: { nodes: [] } } })) as unknown as typeof fetch;
    await expect(shopifyWriteBack("s.myshopify.com", { accessToken: "T", locationId: "1" }, none).pushStock("X", 1)).resolves.toBeUndefined();
    let n = 0;
    const bad = (async () => (n++ === 0 ? res({ data: { inventoryItems: { nodes: [{ id: "i" }] } } }) : res({ data: { inventorySetQuantities: { userErrors: [{ message: "x" }] } } }))) as unknown as typeof fetch;
    await expect(shopifyWriteBack("s.myshopify.com", { accessToken: "T", locationId: "1" }, bad).pushStock("X", 1)).rejects.toThrow(/channel_api/);
  });
  it("takip: yalnız açık fulfillmentOrder'lar; hepsi tamamsa atlar", async () => {
    const calls: string[] = [];
    const f = (async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)); calls.push(b.query.slice(0, 12));
      if (b.query.includes("fulfillmentOrders")) return res({ data: { order: { fulfillmentOrders: { nodes: [{ id: "f1", status: "OPEN" }, { id: "f2", status: "CLOSED" }] } } } });
      return res({ data: { fulfillmentCreateV2: { userErrors: [] } } });
    }) as unknown as typeof fetch;
    await shopifyWriteBack("s.myshopify.com", { accessToken: "T", locationId: "1" }, f).markShipped("123", "TRK", "DHL");
    expect(calls).toHaveLength(2);
    const done = (async () => res({ data: { order: { fulfillmentOrders: { nodes: [{ id: "f", status: "CLOSED" }] } } } })) as unknown as typeof fetch;
    await shopifyWriteBack("s.myshopify.com", { accessToken: "T", locationId: "1" }, done).markShipped("123", "TRK", "DHL");
  });
});

describe("WooCommerce write-back", () => {
  it("stok: SKU→ürün id→PUT; takip: not + completed", async () => {
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return res(url.includes("products?sku") ? [{ id: 42 }] : {}); }) as unknown as typeof fetch;
    const wb = wooWriteBack("shop.de", { consumerKey: "ck", consumerSecret: "cs" }, f);
    await wb.pushStock("A B", 7);
    expect(calls[0]!.url).toContain("sku=A%20B");
    expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({ manage_stock: true, stock_quantity: 7 });
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("ck:cs").toString("base64")}`);
    await wb.markShipped("727", "TRK1", "DPD");
    expect(calls.slice(2).map((c) => c.init!.method)).toEqual(["POST", "PUT"]);
    expect(JSON.parse(String(calls[3]!.init!.body)).status).toBe("completed");
  });
});

describe("eBay write-back", () => {
  it("stok + takip (lineItems siparişten okunur, taşıyıcı kodu eşlenir)", async () => {
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("oauth2/token")) return res({ access_token: "T" });
      if (url.endsWith("/order/1-2")) return res({ lineItems: [{ lineItemId: "L1", quantity: 2 }] });
      return res({});
    }) as unknown as typeof fetch;
    const wb = ebayWriteBack({ clientId: "a", clientSecret: "b", refreshToken: "c" }, f);
    await wb.pushStock("S1", 4);
    expect(JSON.parse(String(calls[1]!.init!.body)).requests[0]).toEqual({ sku: "S1", shipToLocationAvailability: { quantity: 4 } });
    await wb.markShipped("1-2", "TRK", "HERMES");
    const last = JSON.parse(String(calls[calls.length - 1]!.init!.body));
    expect(last).toMatchObject({ shippingCarrierCode: "Hermes", trackingNumber: "TRK", lineItems: [{ lineItemId: "L1", quantity: 2 }] });
  });
  it("API hatası kodlanır", async () => {
    const f = (async () => res({}, false, 500)) as unknown as typeof fetch;
    await expect(ebayWriteBack({ clientId: "a", clientSecret: "b", refreshToken: "c" }, f).pushStock("S", 1)).rejects.toThrow(/channel_api/);
  });
});

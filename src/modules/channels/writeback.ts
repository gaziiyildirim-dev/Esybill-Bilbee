import { AppError } from "../core/errors";
import { KauflandClient, type KauflandCredentials } from "./kaufland/adapter";
import { OttoClient, type OttoCredentials } from "./otto/adapter";
import { EtsyClient, type EtsyCredentials } from "./etsy/adapter";

type F = typeof fetch;
export interface WriteBack {
  pushStock(sku: string, available: number): Promise<void>;
  markShipped(externalOrderId: string, trackingNumber: string, carrier: string): Promise<void>;
}

const SHOPIFY_API = "2025-01";
export interface ShopifyCreds { accessToken: string; locationId: string }
export interface WooCreds { consumerKey: string; consumerSecret: string; webhookSecret?: string }
export interface EbayWbCreds { clientId: string; clientSecret: string; refreshToken: string; sandbox?: boolean }

async function ok(r: Response, channel: string) {
  if (!r.ok) throw new AppError("channel_api", { channel, status: r.status });
  return r;
}

/** Shopify Admin GraphQL (Custom-App-Token). Endpunkte/Mutationen laut Shopify-Doku; UNVERIFIZIERT gegen Live-Shop. */
export function shopifyWriteBack(shop: string, c: ShopifyCreds, f: F = fetch): WriteBack {
  const gql = async <T,>(query: string, variables: Record<string, unknown>): Promise<T> => {
    const r = await ok(await f(`https://${shop}/admin/api/${SHOPIFY_API}/graphql.json`, {
      method: "POST", headers: { "content-type": "application/json", "x-shopify-access-token": c.accessToken }, body: JSON.stringify({ query, variables }),
    }), "Shopify");
    const j = (await r.json()) as { data?: T; errors?: unknown };
    if (j.errors || !j.data) throw new AppError("channel_api", { channel: "Shopify", status: 200 });
    return j.data;
  };
  const loc = c.locationId.startsWith("gid://") ? c.locationId : `gid://shopify/Location/${c.locationId}`;
  return {
    async pushStock(sku, available) {
      const q = await gql<{ inventoryItems: { nodes: { id: string }[] } }>(
        `query($q:String!){ inventoryItems(first:1, query:$q){ nodes{ id } } }`, { q: `sku:${JSON.stringify(sku)}` });
      const id = q.inventoryItems.nodes[0]?.id;
      if (!id) return; // Artikel im Shop nicht vorhanden: überspringen
      const m = await gql<{ inventorySetQuantities: { userErrors: { message: string }[] } }>(
        `mutation($i:InventorySetQuantitiesInput!){ inventorySetQuantities(input:$i){ userErrors{ field message } } }`,
        { i: { name: "available", reason: "correction", ignoreCompareQuantity: true, quantities: [{ inventoryItemId: id, locationId: loc, quantity: Math.max(0, Math.trunc(available)) }] } });
      if (m.inventorySetQuantities.userErrors.length) throw new AppError("channel_api", { channel: "Shopify", status: 422 });
    },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      const q = await gql<{ order: { fulfillmentOrders: { nodes: { id: string; status: string }[] } } | null }>(
        `query($id:ID!){ order(id:$id){ fulfillmentOrders(first:10){ nodes{ id status } } } }`, { id: `gid://shopify/Order/${externalOrderId}` });
      const open = (q.order?.fulfillmentOrders.nodes ?? []).filter((n) => n.status === "OPEN" || n.status === "IN_PROGRESS");
      if (!open.length) return; // bereits erfüllt
      const m = await gql<{ fulfillmentCreateV2: { userErrors: { message: string }[] } }>(
        `mutation($f:FulfillmentV2Input!){ fulfillmentCreateV2(fulfillment:$f){ userErrors{ field message } } }`,
        { f: { notifyCustomer: false, trackingInfo: { number: trackingNumber, company: carrier }, lineItemsByFulfillmentOrder: open.map((n) => ({ fulfillmentOrderId: n.id })) } });
      if (m.fulfillmentCreateV2.userErrors.length) throw new AppError("channel_api", { channel: "Shopify", status: 422 });
    },
  };
}

/** WooCommerce REST v3 (Basic Auth über HTTPS mit Consumer Key/Secret). Tracking: Bestellnotiz an Kunden + Status "completed". */
export function wooWriteBack(host: string, c: WooCreds, f: F = fetch): WriteBack {
  const auth = `Basic ${Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString("base64")}`;
  const call = async (path: string, init?: RequestInit) =>
    (await ok(await f(`https://${host}/wp-json/wc/v3${path}`, { ...init, headers: { authorization: auth, "content-type": "application/json", ...(init?.headers ?? {}) } }), "WooCommerce")).json() as Promise<unknown>;
  return {
    async pushStock(sku, available) {
      const list = (await call(`/products?sku=${encodeURIComponent(sku)}`)) as { id: number; type?: string }[];
      const p = list[0];
      if (!p) return;
      await call(`/products/${p.id}`, { method: "PUT", body: JSON.stringify({ manage_stock: true, stock_quantity: Math.max(0, Math.trunc(available)) }) });
    },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      await call(`/orders/${encodeURIComponent(externalOrderId)}/notes`, { method: "POST", body: JSON.stringify({ note: `${carrier}: ${trackingNumber}`, customer_note: true }) });
      await call(`/orders/${encodeURIComponent(externalOrderId)}`, { method: "PUT", body: JSON.stringify({ status: "completed" }) });
    },
  };
}

const EBAY_CARRIER: Record<string, string> = { DHL: "DHL", DPD: "DPD", HERMES: "Hermes", GLS: "GLS", DP: "DeutschePost" };

/** eBay Inventory/Fulfillment API. Bestandsabgleich nur für Inventory-API-Listings (SKU); UNVERIFIZIERT gegen Live-Konto. */
export function ebayWriteBack(c: EbayWbCreds, f: F = fetch): WriteBack {
  const base = c.sandbox ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  const token = async () => {
    const r = await ok(await f(`${base}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refreshToken, scope: "https://api.ebay.com/oauth/api_scope/sell.inventory https://api.ebay.com/oauth/api_scope/sell.fulfillment" }),
    }), "eBay");
    return ((await r.json()) as { access_token: string }).access_token;
  };
  return {
    async pushStock(sku, available) {
      const t = await token();
      await ok(await f(`${base}/sell/inventory/v1/bulk_update_price_quantity`, {
        method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" },
        body: JSON.stringify({ requests: [{ sku, shipToLocationAvailability: { quantity: Math.max(0, Math.trunc(available)) } }] }),
      }), "eBay");
    },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      const t = await token();
      const o = await ok(await f(`${base}/sell/fulfillment/v1/order/${encodeURIComponent(externalOrderId)}`, { headers: { authorization: `Bearer ${t}` } }), "eBay");
      const order = (await o.json()) as { lineItems?: { lineItemId: string; quantity: number }[] };
      await ok(await f(`${base}/sell/fulfillment/v1/order/${encodeURIComponent(externalOrderId)}/shipping_fulfillment`, {
        method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" },
        body: JSON.stringify({ lineItems: (order.lineItems ?? []).map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })), shippedDate: new Date().toISOString(), shippingCarrierCode: EBAY_CARRIER[carrier] ?? carrier, trackingNumber }),
      }), "eBay");
    },
  };
}

/** Kaufland: Bestandsabgleich nicht angebunden (Offer-Zuordnung über EAN nötig) → pushStock ist bewusst ein No-op. Versand: je Order-Unit PATCH /send. */
export function kauflandWriteBack(c: KauflandCredentials, f: F = fetch): WriteBack {
  const api = new KauflandClient(c, f);
  return {
    async pushStock() { /* nicht unterstützt */ },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      const o = await api.call<{ data?: { order_units?: { id_order_unit: number | string; status?: string }[] } }>("GET", `/orders/${encodeURIComponent(externalOrderId)}`);
      const units = (o.data?.order_units ?? []).filter((u) => !["shipped", "cancelled", "returned"].includes((u.status ?? "").toLowerCase()));
      for (const u of units) await api.call("PATCH", `/order-units/${encodeURIComponent(String(u.id_order_unit))}/send`, { carrier_code: carrier, tracking_numbers: trackingNumber });
    },
  };
}
/** OTTO: Versandmeldung POST /v1/shipments (shipFrom ist Pflicht und wird beim Speichern aus der Firmenadresse übernommen). */
export function ottoWriteBack(c: OttoCredentials & { shipFrom?: { city: string; zipCode: string; countryCode: string } }, f: F = fetch): WriteBack {
  const api = new OttoClient(c, f);
  return {
    async pushStock() { /* nicht unterstützt */ },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      if (!c.shipFrom) throw new AppError("channel_api", { channel: "OTTO", status: 422 });
      const token = await api.token();
      const o = await api.call<{ positionItems?: { positionItemId: string }[] }>("GET", `/v4/orders/${encodeURIComponent(externalOrderId)}`, undefined, token);
      const items = o.positionItems ?? [];
      if (!items.length) return;
      await api.call("POST", "/v1/shipments", { trackingKey: { carrier: carrier === "DP" ? "DEUTSCHE_POST" : carrier, trackingNumber }, shipDate: new Date().toISOString(), shipFromAddress: c.shipFrom, positionItems: items.map((i) => ({ positionItemId: i.positionItemId, salesOrderId: externalOrderId })) }, token);
    },
  };
}
/** Etsy: Tracking an den Beleg hängen (Scope transactions_w). Bestandsabgleich nicht angebunden. */
export function etsyWriteBack(c: EtsyCredentials, f: F = fetch, onRotate?: (c: EtsyCredentials) => Promise<void>): WriteBack {
  const api = new EtsyClient(c, f, onRotate);
  return {
    async pushStock() { /* nicht unterstützt */ },
    async markShipped(externalOrderId, trackingNumber, carrier) {
      const token = await api.token();
      await api.call("POST", `/application/shops/${encodeURIComponent(api.shopId)}/receipts/${encodeURIComponent(externalOrderId)}/tracking`, token, { tracking_code: trackingNumber, carrier_name: carrier, send_bcc: false });
    },
  };
}

import type { UnifiedOrder } from "../types";
import { shopwareOrderToUnified } from "./mapper";
import { AppError } from "../../core/errors";

export interface ShopwareCredentials { baseUrl: string; clientId: string; clientSecret: string }
type F = typeof fetch;

/** Shopware 6 Admin API (OAuth client_credentials). Endpunkte laut Shopware-Doku; UNVERIFIZIERT gegen Live-Shop. */
export class ShopwareAdapter {
  constructor(private c: ShopwareCredentials, private f: F = fetch) {}
  private get base() { return this.c.baseUrl.replace(/\/+$/, ""); }

  private async token(): Promise<string> {
    const r = await this.f(`${this.base}/api/oauth/token`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: this.c.clientId, client_secret: this.c.clientSecret }),
    });
    if (!r.ok) throw new AppError("channel_auth", { channel: "Shopware", status: r.status });
    return ((await r.json()) as { access_token: string }).access_token;
  }

  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const token = await this.token();
    const out: UnifiedOrder[] = [];
    for (let page = 1; page <= 20; page++) {
      const r = await this.f(`${this.base}/api/search/order`, {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          page, limit: 50,
          filter: [{ type: "range", field: "orderDateTime", parameters: { gte: since.toISOString() } }],
          sort: [{ field: "orderDateTime", order: "ASC" }],
          associations: { lineItems: {}, orderCustomer: {}, currency: {}, billingAddress: { associations: { country: {} } }, deliveries: { associations: { shippingOrderAddress: { associations: { country: {} } } } }, transactions: { associations: { stateMachineState: {} } } },
        }),
      });
      if (!r.ok) throw new AppError("channel_api", { channel: "Shopware", status: r.status });
      const j = (await r.json()) as { data?: unknown[] };
      const rows = j.data ?? [];
      for (const o of rows) out.push(shopwareOrderToUnified(o));
      if (rows.length < 50) break;
    }
    return out;
  }
}

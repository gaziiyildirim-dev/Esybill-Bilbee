import type { UnifiedOrder } from "../types";
import { amazonOrderToUnified } from "./mapper";
import { AppError } from "../../core/errors";

export interface AmazonCredentials { clientId: string; clientSecret: string; refreshToken: string; marketplaceIds: string[]; endpoint?: string }
type F = typeof fetch;

/**
 * Amazon SP-API Orders v0 (Login with Amazon, Refresh-Token). Endpunkt EU: sellingpartnerapi-eu.amazon.com.
 * UNVERIFIZIERT gegen Live-Konto. Käufer-PII (Name/Adresse) erfordert eine Restricted-Data-Token-Rolle; ohne sie fehlen Adressfelder.
 */
export class AmazonAdapter {
  constructor(private c: AmazonCredentials, private f: F = fetch) {}
  private get base() { return this.c.endpoint ?? "https://sellingpartnerapi-eu.amazon.com"; }

  private async token(): Promise<string> {
    const r = await this.f("https://api.amazon.com/auth/o2/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.c.refreshToken, client_id: this.c.clientId, client_secret: this.c.clientSecret }),
    });
    if (!r.ok) throw new AppError("channel_auth", { channel: "Amazon", status: r.status });
    return ((await r.json()) as { access_token: string }).access_token;
  }

  private async get<T>(path: string, token: string): Promise<T> {
    const r = await this.f(`${this.base}${path}`, { headers: { "x-amz-access-token": token } });
    if (!r.ok) throw new AppError("channel_api", { channel: "Amazon", status: r.status });
    return (await r.json()) as T;
  }

  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const token = await this.token();
    const out: UnifiedOrder[] = [];
    let next: string | undefined;
    for (let page = 0; page < 20; page++) {
      const q = next
        ? `NextToken=${encodeURIComponent(next)}`
        : `MarketplaceIds=${this.c.marketplaceIds.join(",")}&CreatedAfter=${encodeURIComponent(since.toISOString())}&OrderStatuses=Unshipped,PartiallyShipped`;
      const j = await this.get<{ payload?: { Orders?: { AmazonOrderId: string }[]; NextToken?: string } }>(`/orders/v0/orders?${q}`, token);
      for (const o of j.payload?.Orders ?? []) {
        const it = await this.get<{ payload?: { OrderItems?: unknown[] } }>(`/orders/v0/orders/${encodeURIComponent(o.AmazonOrderId)}/orderItems`, token);
        out.push(amazonOrderToUnified({ order: o, items: it.payload?.OrderItems ?? [] }));
      }
      next = j.payload?.NextToken;
      if (!next) break;
    }
    return out;
  }
}

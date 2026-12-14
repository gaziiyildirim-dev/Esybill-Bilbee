import type { UnifiedOrder } from "../types";
import { ebayOrderToUnified } from "./mapper";
import { AppError } from "../../core/errors";

export interface EbayCredentials { clientId: string; clientSecret: string; refreshToken: string; sandbox?: boolean }
type F = typeof fetch;

/** eBay Sell Fulfillment API (OAuth refresh-token flow). Endpunkte laut eBay-Doku; UNVERIFIZIERT gegen Live-Konto. */
export class EbayAdapter {
  constructor(private c: EbayCredentials, private f: F = fetch) {}
  private get base() { return this.c.sandbox ? "https://api.sandbox.ebay.com" : "https://api.ebay.com"; }

  private async token(): Promise<string> {
    const r = await this.f(`${this.base}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${this.c.clientId}:${this.c.clientSecret}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.c.refreshToken, scope: "https://api.ebay.com/oauth/api_scope/sell.fulfillment" }),
    });
    if (!r.ok) throw new AppError("channel_auth", { channel: "eBay", status: r.status });
    return ((await r.json()) as { access_token: string }).access_token;
  }

  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const token = await this.token();
    const out: UnifiedOrder[] = [];
    let url: string | null = `${this.base}/sell/fulfillment/v1/order?limit=50&filter=${encodeURIComponent(`creationdate:[${since.toISOString()}..]`)}`;
    for (let page = 0; url && page < 20; page++) {
      const r: Response = await this.f(url, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new AppError("channel_api", { channel: "eBay", status: r.status });
      const j = (await r.json()) as { orders?: unknown[]; next?: string };
      for (const o of j.orders ?? []) out.push(ebayOrderToUnified(o));
      url = j.next ?? null;
    }
    return out;
  }
}

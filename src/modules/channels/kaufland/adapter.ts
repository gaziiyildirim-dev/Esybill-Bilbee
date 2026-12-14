import { createHmac } from "node:crypto";
import type { UnifiedOrder } from "../types";
import { kauflandUnitsToUnified } from "./mapper";
import { okJson } from "../common";

export interface KauflandCredentials { clientKey: string; secretKey: string }
type F = typeof fetch;
const BASE = "https://sellerapi.kaufland.com/v2";
const UA = "saas-erp/1.0";

/** Signatur: hex(HMAC-SHA256(secret, METHOD "\n" URI "\n" BODY "\n" TIMESTAMP)). UNVERIFIZIERT gegen Live-Konto. */
export function kauflandSign(method: string, uri: string, body: string, ts: number, secret: string) {
  return createHmac("sha256", secret).update(`${method}\n${uri}\n${body}\n${ts}`).digest("hex");
}
export class KauflandClient {
  constructor(private c: KauflandCredentials, private f: F = fetch, private now: () => number = () => Math.floor(Date.now() / 1000)) {}
  async call<T>(method: "GET" | "PATCH", path: string, body?: unknown): Promise<T> {
    const uri = `${BASE}${path}`, ts = this.now(), payload = body === undefined ? "" : JSON.stringify(body);
    const r = await this.f(uri, {
      method, redirect: "error", body: payload || undefined,
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": UA, "shop-client-key": this.c.clientKey, "shop-timestamp": String(ts), "shop-signature": kauflandSign(method, uri, payload, ts, this.c.secretKey) },
    });
    return okJson<T>(r, "Kaufland");
  }
}
export class KauflandAdapter {
  private api: KauflandClient;
  constructor(c: KauflandCredentials, f: F = fetch) { this.api = new KauflandClient(c, f); }
  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const raw: unknown[] = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const j = await this.api.call<{ data?: unknown[] }>("GET", `/order-units?ts_created_from_iso=${encodeURIComponent(since.toISOString())}&storefront=de&limit=100&offset=${offset}`);
      raw.push(...(j.data ?? []));
      if ((j.data ?? []).length < 100) break;
    }
    return kauflandUnitsToUnified(raw);
  }
}

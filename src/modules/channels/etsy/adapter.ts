import type { UnifiedOrder } from "../types";
import { etsyReceiptToUnified } from "./mapper";
import { okJson } from "../common";
import { AppError } from "../../core/errors";

export interface EtsyCredentials { apiKey: string; refreshToken: string; shopId: string; defaultTaxBp?: number }
type F = typeof fetch;
const BASE = "https://api.etsy.com/v3";

/** Etsy OAuth2: Refresh-Token ROTIERT bei jeder Erneuerung → onRotate muss den neuen Wert dauerhaft speichern, sonst bricht die Verbindung. UNVERIFIZIERT gegen Live-Konto. */
export class EtsyClient {
  constructor(private c: EtsyCredentials, private f: F = fetch, private onRotate?: (c: EtsyCredentials) => Promise<void>) {}
  async token(): Promise<string> {
    const r = await this.f(`${BASE}/public/oauth/token`, { method: "POST", redirect: "error", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: this.c.apiKey, refresh_token: this.c.refreshToken }) });
    if (!r.ok) throw new AppError("channel_auth", { channel: "Etsy", status: r.status });
    const j = (await r.json()) as { access_token: string; refresh_token?: string };
    if (j.refresh_token && j.refresh_token !== this.c.refreshToken) {
      this.c = { ...this.c, refreshToken: j.refresh_token };
      await this.onRotate?.(this.c); // schlägt das Speichern fehl, ist die Verbindung verloren → Fehler nicht verschlucken
    }
    return j.access_token;
  }
  async call<T>(method: "GET" | "POST", path: string, token: string, body?: unknown): Promise<T> {
    const r = await this.f(`${BASE}${path}`, { method, redirect: "error", headers: { "x-api-key": this.c.apiKey, authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return okJson<T>(r, "Etsy");
  }
  get shopId() { return this.c.shopId; }
}
export class EtsyAdapter {
  private api: EtsyClient;
  constructor(private c: EtsyCredentials, f: F = fetch, onRotate?: (c: EtsyCredentials) => Promise<void>) { this.api = new EtsyClient(c, f, onRotate); }
  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const token = await this.api.token();
    const out: UnifiedOrder[] = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const j = await this.api.call<{ results?: unknown[] }>("GET", `/application/shops/${encodeURIComponent(this.api.shopId)}/receipts?min_created=${Math.floor(since.getTime() / 1000)}&limit=100&offset=${offset}`, token);
      for (const r of j.results ?? []) out.push(etsyReceiptToUnified(r, this.c.defaultTaxBp ?? 1900));
      if ((j.results ?? []).length < 100) break;
    }
    return out;
  }
}

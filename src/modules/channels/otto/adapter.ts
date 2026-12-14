import type { UnifiedOrder } from "../types";
import { ottoOrderToUnified } from "./mapper";
import { okJson } from "../common";
import { AppError } from "../../core/errors";

export interface OttoCredentials { username: string; password: string; sandbox?: boolean }
type F = typeof fetch;
const host = (sandbox?: boolean) => (sandbox ? "https://sandbox.api.otto.market" : "https://api.otto.market");

/** OTTO Market: OAuth2 password grant (client_id "token-otto-api"). UNVERIFIZIERT gegen Live-Konto. */
export class OttoClient {
  constructor(private c: OttoCredentials, private f: F = fetch) {}
  get base() { return host(this.c.sandbox); }
  async token(): Promise<string> {
    const r = await this.f(`${this.base}/v1/token`, { method: "POST", redirect: "error", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ username: this.c.username, password: this.c.password, grant_type: "password", client_id: "token-otto-api" }) });
    if (!r.ok) throw new AppError("channel_auth", { channel: "OTTO", status: r.status });
    return ((await r.json()) as { access_token: string }).access_token;
  }
  async call<T>(method: "GET" | "POST", path: string, body?: unknown, token?: string): Promise<T> {
    const t = token ?? (await this.token());
    const r = await this.f(`${this.base}${path}`, { method, redirect: "error", headers: { authorization: `Bearer ${t}`, accept: "application/json", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return okJson<T>(r, "OTTO");
  }
}
export class OttoAdapter {
  private api: OttoClient;
  constructor(c: OttoCredentials, f: F = fetch) { this.api = new OttoClient(c, f); }
  async fetchOrdersSince(since: Date): Promise<UnifiedOrder[]> {
    const token = await this.api.token();
    const out: UnifiedOrder[] = [];
    let path: string | null = `/v4/orders?fromDate=${encodeURIComponent(since.toISOString())}&limit=128`;
    for (let page = 0; path && page < 20; page++) {
      const j: { resources?: unknown[]; links?: { rel: string; href: string }[] } = await this.api.call("GET", path, undefined, token);
      for (const o of j.resources ?? []) out.push(ottoOrderToUnified(o));
      const next = j.links?.find((l) => l.rel === "next")?.href;
      path = next && next.startsWith("/") ? next : null; // nur relative Pfade folgen (kein Host-Wechsel)
    }
    return out;
  }
}

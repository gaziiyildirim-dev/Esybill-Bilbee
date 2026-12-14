import { describe, expect, it, vi, beforeEach } from "vitest";
import { z } from "zod";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const H = vi.hoisted(() => ({ members: [{ tenantId: "t", userId: "owner", warehouseIds: ["w1"] }] as any[], proposed: [] as any[], ran: [] as any[] }));
vi.mock("../core/tenant-db", () => ({ prismaBase: { membership: { findFirst: async ({ where }: any) => H.members.find((m) => m.tenantId === where.tenantId && m.userId === where.userId) ?? null } } }));
vi.mock("../agent/tools", () => {
  const mk = (name: string, kind: "read" | "write", perm: string, extra: object = {}) => ({ name, kind, perm, description: `d ${name}`, schema: z.object({ n: z.number().int().min(1).default(1) }), run: async (ctx: any, i: any) => { H.ran.push({ name, ctx, i }); return { ok: true, big: name === "briefing" ? "x".repeat(20000) : undefined }; }, ...extra });
  return { TOOLS: [mk("search_orders", "read", "orders:read"), mk("stock_status", "read", "stock:read"), mk("briefing", "read", "orders:read"), mk("receive_stock", "write", "stock:write"), mk("issue_invoice", "write", "invoices:issue"), mk("pause_autopilot", "read", "orders:read"), mk("remember_note", "write", "orders:read")] };
});
vi.mock("../agent/agent", () => ({ proposeAction: async (ctx: any, name: string, input: any) => { H.proposed.push({ ctx, name, input }); return { id: "act1", tool: name, risk: "normal", preview: [{ label: "x", value: "y" }], expiresAt: "2026-01-01T00:00:00Z" }; } }));

import { handleRpc, MCP_READ, MCP_WRITE } from "./server";
import { openapi } from "../api/openapi";

const P = (perms: string[], o: object = {}) => ({ tenantId: "t", keyId: "k", createdById: "owner", mcp: true, perms: new Set(perms) as any, ...o });
const deps = {} as any;
const rpc = (method: string, params?: unknown, id: unknown = 1) => ({ jsonrpc: "2.0", id, method, params });
const call = async (p: any, name: string, args?: unknown) => (await handleRpc(rpc("tools/call", { name, arguments: args }), p, deps))!.result as any;
beforeEach(() => { H.proposed = []; H.ran = []; H.members = [{ tenantId: "t", userId: "owner", warehouseIds: ["w1"] }]; });

describe("MCP protokolü", () => {
  it("initialize: desteklenen sürümü yankılar, bilinmeyende en yenisini döner; bildirim → null; ping; bilinmeyen yöntem; geçersiz ileti", async () => {
    expect((await handleRpc(rpc("initialize", { protocolVersion: "2025-03-26" }), P([]), deps))!.result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} } });
    expect((await handleRpc(rpc("initialize", { protocolVersion: "1999-01-01" }), P([]), deps))!.result).toMatchObject({ protocolVersion: "2025-06-18" });
    expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, P([]), deps)).toBeNull();
    expect((await handleRpc(rpc("ping"), P([]), deps))!.result).toEqual({});
    expect((await handleRpc(rpc("nope"), P([]), deps))!.error?.code).toBe(-32601);
    expect((await handleRpc([rpc("ping")], P([]), deps))!.error?.code).toBe(-32600); // toplu istek yok
    expect((await handleRpc({ id: 1, method: "ping" }, P([]), deps))!.error?.code).toBe(-32600);
  });
});

describe("araç listesi", () => {
  it("yalnızca izin listesindeki ve anahtarın kapsamına uyan araçlar; JSON şeması üretilir", async () => {
    const r = (await handleRpc(rpc("tools/list"), P(["orders:read", "stock:write"]), deps))!.result as any;
    const names = r.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(["briefing", "receive_stock", "search_orders"]);   // stock_status (stock:read yok), issue_invoice/remember_note/pause_autopilot (izin listesi dışı)
    const w = r.tools.find((t: any) => t.name === "receive_stock");
    expect(w.inputSchema.type).toBe("object"); expect(w.description).toContain("PROPOSAL"); expect(w.annotations.readOnlyHint).toBe(false);
    expect(r.tools.find((t: any) => t.name === "search_orders").annotations.readOnlyHint).toBe(true);
  });
  it("izin listesi: onay/yürütme/fatura/kanal araçları yok", () => {
    const all: string[] = [...MCP_READ, ...MCP_WRITE];
    for (const bad of ["issue_invoice", "email_invoice", "run_dunning", "retry_incident", "create_autopilot", "pause_autopilot", "remember_note", "decide_action", "approve_action"]) expect(all).not.toContain(bad);
  });
});

describe("araç çağrısı", () => {
  it("okuma: çalışır, sonuç metin; bağlam = anahtar kapsamları + sahibin depo kapsamı", async () => {
    const r = await call(P(["orders:read"]), "search_orders", { n: 3 });
    expect(JSON.parse(r.content[0].text)).toMatchObject({ ok: true });
    expect(H.ran[0].ctx).toMatchObject({ tenantId: "t", userId: "owner", role: "CUSTOM", whScope: ["w1"] });
    expect(H.ran[0].i).toEqual({ n: 3 });
  });
  it("büyük sonuç kırpılır", async () => { expect(JSON.parse((await call(P(["orders:read"]), "briefing")).content[0].text)).toMatchObject({ truncated: true }); });
  it("yazma: YALNIZCA öneri oluşturur (run çağrılmaz); yanıt 'uygulanmadı' der", async () => {
    const r = await call(P(["stock:write"]), "receive_stock", { n: 2 });
    expect(H.proposed).toHaveLength(1); expect(H.ran).toHaveLength(0);
    const o = JSON.parse(r.content[0].text); expect(o).toMatchObject({ status: "pending_approval", actionId: "act1" }); expect(o.note).toContain("NOT executed");
    expect(H.proposed[0].ctx.userId).toBe("owner");
  });
  it("yetkisiz/izin dışı/bilinmeyen araç → hata, hiçbir şey çalışmaz", async () => {
    for (const [p, n] of [[P(["orders:read"]), "receive_stock"], [P(["orders:read"]), "stock_status"], [P(["invoices:issue"]), "issue_invoice"], [P(["orders:read"]), "nope"], [P(["orders:read"]), "pause_autopilot"]] as const) expect((await call(p as any, n)).isError).toBe(true);
    expect(H.ran).toHaveLength(0); expect(H.proposed).toHaveLength(0);
  });
  it("geçersiz argüman → invalid_arguments; anahtar sahibi üyelikten çıktıysa erişim yok", async () => {
    expect(JSON.parse((await call(P(["orders:read"]), "search_orders", { n: 0 })).content[0].text)).toMatchObject({ error: "invalid_arguments", fields: ["n"] });
    H.members = [];
    expect(JSON.parse((await call(P(["orders:read"]), "search_orders")).content[0].text)).toMatchObject({ error: "no_access" });
  });
});

describe("OpenAPI", () => {
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : [p]; });
  it("v1 route dosyalarıyla birebir uyumlu (yol + yöntem)", () => {
    const root = join(__dirname, "../../app/api/v1");
    const actual = new Set<string>();
    for (const f of files(root).filter((x) => x.endsWith("route.ts"))) {
      const path = "/" + f.slice(root.length + 1).replace(/\/?route\.ts$/, "").replace(/\[(\w+)\]/g, "{$1}");
      if (path === "/openapi.json") continue;
      const src = require("node:fs").readFileSync(f, "utf8") as string;
      for (const m of ["GET", "POST"]) if (new RegExp(`export const ${m}\\b`).test(src)) actual.add(`${m.toLowerCase()} ${path}`);
    }
    const spec = new Set(Object.entries(openapi.paths).flatMap(([p, ops]) => Object.keys(ops).filter((k) => ["get", "post"].includes(k)).map((m) => `${m} ${p}`)));
    expect([...spec].sort()).toEqual([...actual].sort());
  });
});

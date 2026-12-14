import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { apiKey: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R) => Object.entries(w).every(([k, v]) => (v === null ? r[k] == null : r[k] === v));
  const db: R = {
    apiKey: {
      findFirst: async ({ where }: R) => { const r = T.apiKey!.find((x) => ok(x, where)); return r ? { ...r } : null; },
      create: async ({ data }: R) => { const r = { id: `k${++seq}`, revokedAt: null, lastUsedAt: null, ...data }; T.apiKey!.push(r); return { ...r }; },
      updateMany: async ({ where, data }: R) => { const h = T.apiKey!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    },
  };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { authenticateApiKey, createApiKey, revokeApiKey, KEY_PREFIX } from "./api-keys";
import { api, pageOut, pageParams, RATE } from "./handler";
import { orderOut, invoiceOut } from "./serialize";
import { AppError } from "../core/errors";

const owner = { role: "OWNER" as const };
const base = { tenantId: "t", actorId: "u", actor: owner };
const NOW = new Date("2026-03-01T10:00:00Z");
beforeEach(() => { H.T.apiKey = []; H.T.audit = []; });

describe("anahtar yaşam döngüsü", () => {
  it("oluşturma: yalnızca özet saklanır, düz anahtar dönmesi dışında hiçbir yerde yok; denetim yazılır", async () => {
    const r = await createApiKey({ ...base, name: "Make", scopes: ["orders:read", "stock:write"] });
    expect(r.key.startsWith(KEY_PREFIX)).toBe(true);
    expect(JSON.stringify(H.T.apiKey)).not.toContain(r.key);
    expect(JSON.stringify(H.T.audit)).not.toContain(r.key);
    expect(H.T.apiKey![0]!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(H.T.audit![0]).toMatchObject({ action: "apikey.create" });
  });
  it("doğrulama: ad, kapsam (devredilemez/bilinmeyen/boş), geçmiş son kullanma, yetkisiz kullanıcı, yükseltme", async () => {
    await expect(createApiKey({ ...base, name: "x", scopes: ["orders:read"] })).rejects.toMatchObject({ code: "key_name" });
    await expect(createApiKey({ ...base, name: "Make", scopes: [] })).rejects.toMatchObject({ code: "key_scopes" });
    await expect(createApiKey({ ...base, name: "Make", scopes: ["team:manage"] })).rejects.toMatchObject({ code: "key_scopes" });
    await expect(createApiKey({ ...base, name: "Make", scopes: ["accounting:export"] })).rejects.toMatchObject({ code: "key_scopes" }); // API'nin kullanmadığı kapsam
    await expect(createApiKey({ ...base, name: "Make", scopes: ["orders:read"], expiresAt: new Date("2020-01-01"), now: NOW })).rejects.toMatchObject({ code: "key_expiry" });
    await expect(createApiKey({ ...base, actor: { role: "MEMBER" }, name: "Make", scopes: ["orders:read"] })).rejects.toThrow("Yetki yok");
    await expect(createApiKey({ ...base, actor: { role: "CUSTOM", perms: new Set(["team:manage", "orders:read"]) }, name: "Make", scopes: ["stock:write"] })).rejects.toMatchObject({ code: "no_access" });
    expect(H.T.apiKey).toHaveLength(0);
  });
  it("kimlik doğrulama: geçerli anahtar; yanlış/eksik/biçimsiz/iptal/süresi dolmuş → null", async () => {
    const { key, id } = await createApiKey({ ...base, name: "Make", scopes: ["orders:read"], expiresAt: new Date("2026-06-01"), now: NOW });
    const p = await authenticateApiKey(`Bearer ${key}`, NOW);
    expect(p).toMatchObject({ tenantId: "t", keyId: id }); expect(p!.perms.has("orders:read")).toBe(true); expect(p!.perms.has("stock:write")).toBe(false);
    expect(await authenticateApiKey(`Bearer ${key}x`, NOW)).toBeNull();
    expect(await authenticateApiKey(null, NOW)).toBeNull();
    expect(await authenticateApiKey(`Basic ${key}`, NOW)).toBeNull();
    expect(await authenticateApiKey(`Bearer ${"a".repeat(40)}`, NOW)).toBeNull();
    expect(await authenticateApiKey(`Bearer ${key}`, new Date("2026-07-01"))).toBeNull(); // süresi dolmuş
    await revokeApiKey({ ...base, id, now: NOW });
    expect(await authenticateApiKey(`Bearer ${key}`, NOW)).toBeNull();
    await expect(revokeApiKey({ ...base, id })).rejects.toMatchObject({ code: "not_found" }); // zaten iptal
    await expect(revokeApiKey({ ...base, tenantId: "baska", id })).rejects.toMatchObject({ code: "not_found" });
  });
  it("lastUsedAt en fazla 10 dakikada bir yazılır", async () => {
    const { key } = await createApiKey({ ...base, name: "Make", scopes: ["orders:read"] });
    await authenticateApiKey(`Bearer ${key}`, NOW);
    const first = H.T.apiKey![0]!.lastUsedAt;
    await authenticateApiKey(`Bearer ${key}`, new Date(NOW.getTime() + 60_000));
    expect(H.T.apiKey![0]!.lastUsedAt).toBe(first);
    await authenticateApiKey(`Bearer ${key}`, new Date(NOW.getTime() + 11 * 60_000));
    expect(H.T.apiKey![0]!.lastUsedAt).not.toBe(first);
  });
});

describe("istek sarmalayıcı", () => {
  const ctx = { params: Promise.resolve({}) };
  const call = (h: ReturnType<typeof api>, key?: string) => h(new Request("http://x/api/v1/t", { headers: key ? { authorization: `Bearer ${key}` } : {} }), ctx);
  it("401 (anahtarsız/yanlış), 403 (kapsam yok), 200, AppError→404/422, beklenmeyen hata→500 (ayrıntı sızmaz)", async () => {
    const { key } = await createApiKey({ ...base, name: "Make", scopes: ["orders:read"] });
    const ok = api("orders:read", async () => new Response("{}", { status: 200 }));
    expect((await call(ok)).status).toBe(401);
    expect((await call(ok, "erp_live_yanlis_yanlis_yanlis")).status).toBe(401);
    expect((await call(api("stock:write", async () => new Response("{}")), key)).status).toBe(403);
    expect((await call(ok, key)).status).toBe(200);
    expect((await call(api("orders:read", async () => { throw new AppError("not_found"); }), key)).status).toBe(404);
    expect((await call(api("orders:read", async () => { throw new AppError("qty_invalid"); }), key)).status).toBe(422);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call(api("orders:read", async () => { throw new Error("SECRET db password"); }), key);
    expect(r.status).toBe(500); expect(await r.text()).not.toContain("SECRET");
  });
  it("hız sınırı: limit aşılınca 429 + Retry-After", async () => {
    const { key } = await createApiKey({ ...base, name: "Rate", scopes: ["orders:read"] });
    const h = api("orders:read", async () => new Response("{}"));
    let last = 200;
    for (let i = 0; i <= RATE.max; i++) last = (await call(h, key)).status;
    expect(last).toBe(429);
    expect((await call(h, key)).headers.get("retry-after")).toBe("60");
  });
});

describe("sayfalama ve serileştirme", () => {
  it("limit sınırları ve next_cursor", () => {
    expect(pageParams(new URL("http://x/?limit=9999")).limit).toBe(100);
    expect(pageParams(new URL("http://x/?limit=0")).limit).toBe(1);
    expect(pageParams(new URL("http://x/?limit=abc")).limit).toBe(50);
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(pageOut(rows, 2)).toEqual({ data: [{ id: "a" }, { id: "b" }], next_cursor: "b" });
    expect(pageOut(rows, 3)).toEqual({ data: rows, next_cursor: null });
  });
  it("iç alanlar sızmaz", () => {
    const o = orderOut({ id: "1", orderNumber: "N", externalId: null, status: "NEW", paymentStatus: "PAID", currency: "EUR", shippingCents: 0, totalCents: 1, tags: [], placedAt: new Date(), customerId: null, tenantId: "SECRET", shippingAddress: { line1: "x" } } as never);
    expect(JSON.stringify(o)).not.toMatch(/SECRET|shippingAddress|tenantId/);
    const i = invoiceOut({ id: "1", number: "R1", kind: "INVOICE", status: "ISSUED", issueDate: new Date(), dueDate: null, currency: "EUR", netCents: 1, taxCents: 0, grossCents: 1, paidCents: 0, orderId: null, customerId: null, pdfStorageKey: "worm/k", sellerSnapshot: { iban: "X" } } as never);
    expect(JSON.stringify(i)).not.toMatch(/worm|sellerSnapshot|iban/);
  });
});

describe("MCP anahtarları", () => {
  it("orders:write yalnızca mcp anahtarında; mcp anahtarı REST'te geçersiz; fatura/kanal kapsamı asla", async () => {
    await expect(createApiKey({ ...base, name: "Make", scopes: ["orders:write"] })).rejects.toMatchObject({ code: "key_scopes" });
    await expect(createApiKey({ ...base, name: "Claude", scopes: ["invoices:issue"], mcp: true })).rejects.toMatchObject({ code: "key_scopes" });
    await expect(createApiKey({ ...base, name: "Claude", scopes: ["channels:manage"], mcp: true })).rejects.toMatchObject({ code: "key_scopes" });
    const { key } = await createApiKey({ ...base, name: "Claude", scopes: ["orders:read", "orders:write"], mcp: true });
    const p = await authenticateApiKey(`Bearer ${key}`);
    expect(p).toMatchObject({ mcp: true, createdById: "u" }); expect(p!.perms.has("orders:write")).toBe(true);
    const res = await api("orders:read", async () => new Response("ok"))(new Request("http://x", { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({}) });
    expect(res.status).toBe(401);
    const rest = await createApiKey({ ...base, name: "Make", scopes: ["orders:read"] });
    expect((await authenticateApiKey(`Bearer ${rest.key}`))!.mcp).toBe(false);
  });
});

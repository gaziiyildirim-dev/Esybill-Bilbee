import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  type R = Record<string, any>;
  const T: Record<string, R[]> = { ep: [], del: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("lte" in v) return r[k] <= v.lte;
      if ("lt" in v) return r[k] < v.lt;
      return true;
    }
    return v instanceof Date ? r[k]?.getTime() === v.getTime() : v === undefined || r[k] === v;
  });
  const model = (name: string, defaults: () => R) => ({
    findMany: async ({ where = {}, take }: R = {}) => T[name]!.filter((x) => ok(x, where)).slice(0, take ?? 1e9).map((x) => ({ ...x })),
    findFirst: async ({ where }: R) => { const r = T[name]!.find((x) => ok(x, where)); return r ? { ...r } : null; },
    create: async ({ data }: R) => {
      if (name === "del" && T.del!.some((x) => x.endpointId === data.endpointId && x.dedupeKey === data.dedupeKey)) throw new Error("unique");
      const r = { id: `${name}${++seq}`, ...defaults(), ...data }; T[name]!.push(r); return { ...r };
    },
    updateMany: async ({ where, data }: R) => {
      const h = T[name]!.filter((x) => ok(x, where));
      h.forEach((x) => Object.entries(data).forEach(([k, v]) => { x[k] = v && typeof v === "object" && "increment" in (v as R) ? x[k] + (v as R).increment : v; }));
      return { count: h.length };
    },
    deleteMany: async ({ where }: R) => { const n = T[name]!.length; T[name] = T[name]!.filter((x) => !ok(x, where)); return { count: n - T[name]!.length }; },
  });
  const db: R = {
    webhookEndpoint: model("ep", () => ({ active: true, failures: 0 })),
    webhookDelivery: model("del", () => ({ status: "PENDING", attempts: 0, lastStatus: null, lastError: null, deliveredAt: null, createdAt: new Date() })),
  };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("./net", async (orig) => ({ ...(await orig<typeof import("./net")>()), assertResolvesPublic: async (h: string) => { if (h === "intern.example.com") throw new Error("url_private"); } }));

import { createEndpoint, deleteEndpoint, deliverDue, emitEvent, sign, MAX_ATTEMPTS, DISABLE_AFTER } from "./service";
import { checkWebhookUrl, isPublicIp } from "./net";

const owner = { role: "OWNER" as const };
const base = { tenantId: "t", actorId: "u", actor: owner };
const NOW = new Date("2026-03-01T10:00:00Z");
beforeEach(() => { H.T.ep = []; H.T.del = []; H.T.audit = []; });

describe("SSRF koruması", () => {
  it("özel/loopback/link-local/CGNAT/ULA adresleri reddedilir, genel adresler kabul", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) expect(isPublicIp(ip), ip).toBe(true);
  });
  it("URL biçimi: yalnızca https, kimlik bilgisi/yerel ad/IP-özel/port kısıtı", () => {
    expect(checkWebhookUrl("https://hook.eu1.make.com/abc").hostname).toBe("hook.eu1.make.com");
    for (const u of ["http://example.com/x", "ftp://example.com", "https://user:pw@example.com", "https://localhost/x", "https://a.internal/x", "https://printer.local/x", "https://intranet/x", "https://127.0.0.1/x", "https://169.254.169.254/latest", "https://[::1]/x", "https://example.com:8080/x", "nonsense"]) expect(() => checkWebhookUrl(u), u).toThrow();
  });
});

describe("uç nokta yönetimi", () => {
  it("oluşturma: sır bir kez döner, şifreli saklanır, denetim yazılır; geçersiz girdiler ve yetkisizlik reddedilir", async () => {
    const r = await createEndpoint({ ...base, url: "https://hook.example.com/x", events: ["order.created", "order.created"] });
    expect(r.secret.startsWith("whsec_")).toBe(true);
    expect(JSON.stringify(H.T.ep)).not.toContain(r.secret);
    expect(H.T.ep![0]!.events).toEqual(["order.created"]);
    expect(H.T.audit![0]).toMatchObject({ action: "webhook.create" });
    await expect(createEndpoint({ ...base, url: "http://x.example.com", events: ["order.created"] })).rejects.toMatchObject({ code: "webhook_url" });
    await expect(createEndpoint({ ...base, url: "https://127.0.0.1/x", events: ["order.created"] })).rejects.toMatchObject({ code: "webhook_url_private" });
    await expect(createEndpoint({ ...base, url: "https://intern.example.com/x", events: ["order.created"] })).rejects.toMatchObject({ code: "webhook_url_private" });
    await expect(createEndpoint({ ...base, url: "https://hook.example.com/x", events: [] })).rejects.toMatchObject({ code: "webhook_events" });
    await expect(createEndpoint({ ...base, url: "https://hook.example.com/x", events: ["stock.low"] })).rejects.toMatchObject({ code: "webhook_events" });
    await expect(createEndpoint({ ...base, actor: { role: "MEMBER" }, url: "https://hook.example.com/x", events: ["order.created"] })).rejects.toThrow("Yetki yok");
  });
  it("tenant başına en fazla 10; başka tenant'ın ucu silinemez", async () => {
    for (let i = 0; i < 10; i++) await createEndpoint({ ...base, url: `https://h${i}.example.com/x`, events: ["order.created"] });
    await expect(createEndpoint({ ...base, url: "https://h11.example.com/x", events: ["order.created"] })).rejects.toMatchObject({ code: "webhook_limit" });
    await expect(deleteEndpoint({ ...base, tenantId: "other", id: H.T.ep![0]!.id })).rejects.toMatchObject({ code: "not_found" });
    await deleteEndpoint({ ...base, id: H.T.ep![0]!.id });
    expect(H.T.ep).toHaveLength(9);
  });
});

describe("olay yayımı", () => {
  it("yalnızca abone etkin uç noktalara; aynı olay çift kuyruklanmaz; başka tenant'a sızmaz", async () => {
    const a = await createEndpoint({ ...base, url: "https://a.example.com/x", events: ["order.created"] });
    await createEndpoint({ ...base, url: "https://b.example.com/x", events: ["invoice.issued"] });
    await createEndpoint({ ...base, tenantId: "other", url: "https://c.example.com/x", events: ["order.created"] });
    await emitEvent({ tenantId: "t", type: "order.created", entityId: "o1", data: { orderId: "o1" }, now: NOW });
    await emitEvent({ tenantId: "t", type: "order.created", entityId: "o1", data: { orderId: "o1" }, now: NOW });
    expect(H.T.del).toHaveLength(1);
    expect(H.T.del![0]).toMatchObject({ endpointId: H.T.ep![0]!.id, event: "order.created", tenantId: "t" });
    expect(a.id).toBe(H.T.ep![0]!.id);
  });
  it("hata fırlatmaz (iş akışını bozmamalı)", async () => {
    const bad = H.db.webhookEndpoint.findMany; H.db.webhookEndpoint.findMany = async () => { throw new Error("db down"); };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(emitEvent({ tenantId: "t", type: "order.created", entityId: "o", data: {} })).resolves.toBeUndefined();
    H.db.webhookEndpoint.findMany = bad; spy.mockRestore();
  });
});

describe("teslimat", () => {
  const setup = async () => { const r = await createEndpoint({ ...base, url: "https://a.example.com/x", events: ["order.created"] }); await emitEvent({ tenantId: "t", type: "order.created", entityId: "o1", data: { orderId: "o1" }, now: NOW }); return r; };
  it("başarı: imza doğrulanabilir, başlıklar doğru, SUCCESS", async () => {
    const { secret } = await setup();
    const calls: any[] = [];
    const r = await deliverDue({ now: NOW, post: async (url, headers, body) => { calls.push({ url, headers, body }); return { status: 200 }; } });
    expect(r).toEqual({ sent: 1, failed: 0, dead: 0 });
    const c = calls[0]; const ts = Number(c.headers["x-webhook-timestamp"]);
    expect(c.headers["x-webhook-signature"]).toBe(`sha256=${sign(secret, ts, c.body)}`);
    expect(c.headers["x-webhook-event"]).toBe("order.created");
    expect(JSON.parse(c.body)).toMatchObject({ id: H.T.del![0]!.id, type: "order.created", data: { orderId: "o1" } });
    expect(H.T.del![0]).toMatchObject({ status: "SUCCESS", lastStatus: 200 });
  });
  it("başarısızlık: artan bekleme, vade gelmeden tekrar gönderilmez; sonra başarıyla biter ve sayaç sıfırlanır", async () => {
    await setup();
    const fail = async () => ({ status: 500 });
    expect(await deliverDue({ now: NOW, post: fail })).toMatchObject({ failed: 1 });
    expect(H.T.del![0]).toMatchObject({ status: "PENDING", attempts: 1, lastError: "http_500" });
    expect(H.T.del![0]!.nextAttemptAt.getTime()).toBe(NOW.getTime() + 60_000);
    expect(await deliverDue({ now: new Date(NOW.getTime() + 30_000), post: fail })).toEqual({ sent: 0, failed: 0, dead: 0 });
    expect(H.T.ep![0]!.failures).toBe(1);
    expect(await deliverDue({ now: new Date(NOW.getTime() + 61_000), post: async () => ({ status: 204 }) })).toMatchObject({ sent: 1 });
    expect(H.T.ep![0]!.failures).toBe(0);
  });
  it("ağ hatası/zaman aşımı da başarısızlık; MAX_ATTEMPTS sonra DEAD", async () => {
    await setup();
    let t = NOW.getTime();
    for (let i = 0; i < MAX_ATTEMPTS; i++) { await deliverDue({ now: new Date(t), post: async () => { throw new Error("timeout"); } }); t += 13 * 3600_000; }
    expect(H.T.del![0]).toMatchObject({ status: "DEAD", attempts: MAX_ATTEMPTS, lastError: "timeout" });
    expect(await deliverDue({ now: new Date(t), post: async () => ({ status: 200 }) })).toEqual({ sent: 0, failed: 0, dead: 0 });
  });
  it("ardışık başarısızlıkta uç nokta otomatik kapanır ve denetim yazılır", async () => {
    await setup();
    H.T.ep![0]!.failures = DISABLE_AFTER - 1;
    await deliverDue({ now: NOW, post: async () => ({ status: 410 }) });
    expect(H.T.ep![0]!.active).toBe(false);
    expect(H.T.audit!.some((a) => a.action === "webhook.autodisable")).toBe(true);
  });
  it("kapalı/silinmiş uç noktaya giden bekleyen teslimat DEAD olur", async () => {
    await setup(); H.T.ep![0]!.active = false;
    expect(await deliverDue({ now: NOW, post: async () => ({ status: 200 }) })).toMatchObject({ dead: 1 });
    expect(H.T.del![0]).toMatchObject({ status: "DEAD", lastError: "endpoint_inactive" });
  });
});

import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { incident: [], webhookEvent: [], channel: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(r[k]);
      if ("not" in v) return r[k] !== v.not;
      if ("lt" in v) return r[k] != null && r[k] < v.lt;
      if ("lte" in v) return r[k] != null && r[k] <= v.lte;
      if ("gt" in v) return r[k] > v.gt;
      return true;
    }
    return r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] ?? 0) + v.increment : v; };
  const table = (n: string) => ({
    findMany: async ({ where = {}, take }: R = {}) => T[n]!.filter((r) => ok(r, where)).slice(0, take ?? 1e9),
    findFirst: async ({ where = {} }: R = {}) => T[n]!.find((r) => ok(r, where)) ?? null,
    findUnique: async ({ where }: R) => T[n]!.find((r) => ok(r, where)) ?? null,
    create: async ({ data }: R) => { const row = { id: `${n}${++seq}`, occurrences: 1, attempts: 0, timesResolved: 0, ...data }; T[n]!.push(row); return row; },
    updateMany: async ({ where = {}, data }: R) => { const hit = T[n]!.filter((r) => ok(r, where)); hit.forEach((r) => apply(r, data)); return { count: hit.length }; },
  });
  const db: R = { incident: table("incident"), webhookEvent: table("webhookEvent"), channel: table("channel") };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { detectWebhookFailures, ignoreIncident, knownFix, recoverIncidents, reportFailure, reportSuccess, retryNow, type RecoveryDeps } from "./incident-service";
import { resolveWebhookChannel } from "./deps";

const T0 = new Date("2026-01-01T10:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);
const inc = () => H.T.incident!;
const mkDeps = (o: Partial<RecoveryDeps> = {}): RecoveryDeps & { calls: string[] } => {
  const calls: string[] = [];
  return { calls, syncChannel: async (id) => { calls.push("sync:" + id); }, requeueWebhook: async (_t, id) => { calls.push("requeue:" + id); }, ...o };
};
beforeEach(() => { for (const k of Object.keys(H.T)) H.T[k]!.length = 0; });

describe("olay kaydı", () => {
  it("geçici hata: OPEN + deneme planı; AUTH: doğrudan NEEDS_HUMAN; gizli bilgi kaydedilmez", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("connect ECONNRESET https://x.io/a?key=SECRET"), now: T0 });
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c2", error: new Error("401 Unauthorized"), now: T0 });
    expect(inc()[0]).toMatchObject({ status: "OPEN", category: "NETWORK" });
    expect(inc()[0]!.nextRetryAt).toEqual(min(5));
    expect(inc()[0]!.message).not.toContain("SECRET");
    expect(inc()[1]).toMatchObject({ status: "NEEDS_HUMAN", category: "AUTH", nextRetryAt: null });
  });
  it("aynı sorun tekrarlanınca tek kayıt, sayaç artar", async () => {
    for (let i = 0; i < 3; i++) await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("fetch failed"), now: min(i) });
    expect(inc()).toHaveLength(1);
    expect(inc()[0]!.occurrences).toBe(3);
  });
  it("OPEN iken kimlik hatası gelirse yükselir (NEEDS_HUMAN)", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("fetch failed"), now: T0 });
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("403 Forbidden"), now: min(1) });
    expect(inc()[0]).toMatchObject({ status: "NEEDS_HUMAN", category: "AUTH" });
  });
  it("başarı: açık sorun doğrulanmış çözülür, denetim kaydı yazılır; yeniden hata → yeniden açılır, geçmiş korunur", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("fetch failed"), now: T0 });
    expect(await reportSuccess({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", now: min(6) })).toBe(true);
    expect(inc()[0]).toMatchObject({ status: "RESOLVED", resolution: "retry_ok", timesResolved: 1 });
    expect(H.T.audit!.map((a) => a.action)).toEqual(["incident.resolve"]);
    expect(await reportSuccess({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1" })).toBe(false); // çift çözme yok
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("timeout"), now: min(60) });
    expect(inc()).toHaveLength(1);
    expect(inc()[0]).toMatchObject({ status: "OPEN", attempts: 0, timesResolved: 1 });
    expect(await knownFix("t", "CHANNEL_SYNC", "NETWORK")).toMatchObject({ times: 1 });
    expect(await knownFix("t", "CHANNEL_SYNC", "AUTH")).toBeNull();
  });
  it("kullanıcı kapattıysa (IGNORED) sessiz kalır", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("fetch failed"), now: T0 });
    await ignoreIncident({ tenantId: "t", userId: "u", id: inc()[0]!.id });
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("fetch failed"), now: min(1) });
    expect(inc()[0]!.status).toBe("IGNORED");
    await expect(ignoreIncident({ tenantId: "t", userId: "u", id: inc()[0]!.id })).rejects.toMatchObject({ code: "incident_closed" });
  });
});

describe("süpürme: güvenli düzeltme + doğrulama", () => {
  const fail = (e = "fetch failed", id = "c1") => reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: id, error: new Error(e), now: T0 });
  it("vadesi gelmeden dokunmaz; vadesi gelince yeniden dener ve çözer", async () => {
    await fail();
    const d = mkDeps();
    expect((await recoverIncidents({ deps: d, now: min(2) })).resolved).toBe(0);
    expect(d.calls).toEqual([]);
    const r = await recoverIncidents({ deps: d, now: min(6) });
    expect(d.calls).toEqual(["sync:c1"]);
    expect(r.resolved).toBe(1);
    expect(inc()[0]).toMatchObject({ status: "RESOLVED", attempts: 1 });
  });
  it("sürekli başarısızsa 3 denemeden sonra NEEDS_HUMAN (denetimli), geri çekilme artarak", async () => {
    await fail();
    const d = mkDeps({ syncChannel: async () => { throw new Error("connect ETIMEDOUT"); } });
    await recoverIncidents({ deps: d, now: min(6) });
    expect(inc()[0]).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(inc()[0]!.nextRetryAt).toEqual(min(6 + 15));
    await recoverIncidents({ deps: d, now: min(25) });
    const r = await recoverIncidents({ deps: d, now: min(25 + 60 + 1) });
    expect(inc()[0]).toMatchObject({ status: "NEEDS_HUMAN", attempts: 3 });
    expect(r.escalated).toBe(1);
    expect(H.T.audit!.some((a) => a.action === "incident.escalate")).toBe(true);
    const before = inc()[0]!.attempts;
    await recoverIncidents({ deps: d, now: min(1000) });
    expect(inc()[0]!.attempts).toBe(before); // NEEDS_HUMAN artık otomatik denenmez
  });
  it("AUTH hatası otomatik denenmez", async () => {
    await fail("401 Unauthorized");
    const d = mkDeps();
    await recoverIncidents({ deps: d, now: min(600) });
    expect(d.calls).toEqual([]);
  });
  it("UNKNOWN: yalnızca bir kez denenir", async () => {
    await fail("weird");
    const d = mkDeps({ syncChannel: async () => { throw new Error("still weird"); } });
    await recoverIncidents({ deps: d, now: min(6) });
    expect(inc()[0]).toMatchObject({ status: "NEEDS_HUMAN", attempts: 1 });
  });
  it("deneme sırasında kategori değişirse (AUTH) hemen insana verilir", async () => {
    await fail();
    const d = mkDeps({ syncChannel: async () => { throw new Error("401 Unauthorized"); } });
    await recoverIncidents({ deps: d, now: min(6) });
    expect(inc()[0]).toMatchObject({ status: "NEEDS_HUMAN", category: "AUTH" });
  });
  it("başka kiracıyı etkilemez; tenantId filtresi çalışır", async () => {
    await fail();
    await reportFailure({ tenantId: "other", kind: "CHANNEL_SYNC", entityId: "x9", error: new Error("fetch failed"), now: T0 });
    const d = mkDeps();
    await recoverIncidents({ deps: d, now: min(6), tenantId: "t" });
    expect(d.calls).toEqual(["sync:c1"]);
  });
});

describe("webhook olayları", () => {
  const ev = (o: Record<string, unknown> = {}) => H.T.webhookEvent!.push({ id: "e1", tenantId: "t", source: "woocommerce", externalId: "shop.de:77", payload: {}, processedAt: null, error: "ECONNRESET db", createdAt: T0, ...o });
  it("10 dakikadan eski, işlenmemiş + hatalı olay tespit edilir; yeni olay edilmez", async () => {
    ev(); ev({ id: "e2", createdAt: min(8) }); ev({ id: "e3", processedAt: T0 }); ev({ id: "e4", error: null });
    expect(await detectWebhookFailures({ now: min(11) })).toBe(1);
    expect(inc()).toHaveLength(1);
    expect(inc()[0]).toMatchObject({ kind: "WEBHOOK", entityId: "e1" });
  });
  it("yeniden kuyruğa al → sonraki süpürmede işlendiği görülünce çözülür", async () => {
    ev();
    const d = mkDeps();
    await recoverIncidents({ deps: d, now: min(11) }); // tespit (vade 5 dk sonra)
    await recoverIncidents({ deps: d, now: min(17) }); // yeniden kuyruğa al
    expect(d.calls).toEqual(["requeue:e1"]);
    expect(inc()[0]!.status).toBe("OPEN");
    H.T.webhookEvent![0]!.processedAt = min(18);
    const r = await recoverIncidents({ deps: d, now: min(19) });
    expect(r.resolved).toBe(1);
    expect(inc()[0]).toMatchObject({ status: "RESOLVED", resolution: "retry_ok" });
  });
  it("kanal çözümü: Woo host eşleşmesi; Shopify tek kanal; belirsizse hata", async () => {
    H.T.channel!.push({ id: "w1", tenantId: "t", type: "WOOCOMMERCE", externalShopId: "shop.de", active: true }, { id: "w2", tenantId: "t", type: "WOOCOMMERCE", externalShopId: "b.de", active: true }, { id: "s1", tenantId: "t", type: "SHOPIFY", externalShopId: "a.myshopify.com", active: true });
    expect(await resolveWebhookChannel("t", "woocommerce", "b.de:5")).toBe("w2");
    expect(await resolveWebhookChannel("t", "shopify", "wh-1")).toBe("s1");
    await expect(resolveWebhookChannel("t", "woocommerce", "zzz:5")).rejects.toMatchObject({ code: "incident_channel_ambiguous" });
  });
});

describe("kullanıcı: şimdi tekrar dene", () => {
  it("NEEDS_HUMAN (AUTH) kimlik düzeltildikten sonra elle denenir; başarı doğrulanır", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("401 Unauthorized"), now: T0 });
    const r = await retryNow({ tenantId: "t", id: inc()[0]!.id, deps: mkDeps(), now: min(1) });
    expect(r.ok).toBe(true);
    expect(inc()[0]).toMatchObject({ status: "RESOLVED", resolution: "recovered" });
  });
  it("başarısızsa AppError; kapalı olay denenemez; başka kiracı göremez", async () => {
    await reportFailure({ tenantId: "t", kind: "CHANNEL_SYNC", entityId: "c1", error: new Error("401"), now: T0 });
    const id = inc()[0]!.id;
    await expect(retryNow({ tenantId: "t", id, deps: mkDeps({ syncChannel: async () => { throw new Error("401 again"); } }) })).rejects.toMatchObject({ code: "incident_retry_failed" });
    await expect(retryNow({ tenantId: "other", id, deps: mkDeps() })).rejects.toMatchObject({ code: "not_found" });
    await ignoreIncident({ tenantId: "t", userId: "u", id });
    await expect(retryNow({ tenantId: "t", id, deps: mkDeps() })).rejects.toMatchObject({ code: "incident_closed" });
  });
});

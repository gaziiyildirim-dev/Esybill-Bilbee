import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { incident: [], purchaseOrder: [], stockLevel: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (k === "OR") return v.some((x: R) => ok(r, x));
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(r[k]);
      if ("lt" in v) return r[k] < v.lt;
      return true;
    }
    return r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] ?? 0) + v.increment : v; };
  const table = (n: string) => ({
    findMany: async ({ where = {} }: R = {}) => T[n]!.filter((r) => ok(r, where)).map((r) => (n === "purchaseOrder" ? { ...r, supplier: r.supplier } : n === "stockLevel" ? { ...r, product: r.product } : r)),
    findFirst: async ({ where = {} }: R = {}) => T[n]!.find((r) => ok(r, where)) ?? null,
    create: async ({ data }: R) => { const row = { id: `${n}${++seq}`, occurrences: 1, attempts: 0, timesResolved: 0, ...data }; T[n]!.push(row); return row; },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((r) => ok(r, where)); h.forEach((r) => apply(r, data)); return { count: h.length }; },
  });
  const db: R = {}; for (const n of Object.keys(T)) db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { attentionCleared, detectAttention, poDaysLate, stockBroken, verifyAttention } from "./detectors";
import { ignoreIncident, retryNow } from "./incident-service";

const NOW = new Date("2026-03-31T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86400000);
const deps = { syncChannel: async () => {}, requeueWebhook: async () => {} };
beforeEach(() => { for (const k of Object.keys(H.T)) H.T[k]!.length = 0; });

describe("saf kurallar", () => {
  it("gecikme: teslim süresi + 3 gün toleranstan sonra", () => {
    expect(poDaysLate({ orderedAt: ago(10), createdAt: ago(12), leadTimeDays: 7 }, NOW)).toBe(0); // tam sınır
    expect(poDaysLate({ orderedAt: ago(12), createdAt: ago(12), leadTimeDays: 7 }, NOW)).toBe(2);
    expect(poDaysLate({ orderedAt: null, createdAt: ago(20), leadTimeDays: 7 }, NOW)).toBe(10); // orderedAt yoksa createdAt
  });
  it("stok tutarsızlığı: yalnızca negatifler", () => {
    expect(stockBroken({ onHand: -1, reserved: 0 })).toBe(true);
    expect(stockBroken({ onHand: 3, reserved: -2 })).toBe(true);
    expect(stockBroken({ onHand: 3, reserved: 9 })).toBe(false); // stok açığı (backorder) normal
  });
});

describe("tespit + doğrulama", () => {
  beforeEach(() => {
    H.T.purchaseOrder!.push(
      { id: "po1", tenantId: "t", number: "PO-1", status: "ORDERED", orderedAt: ago(20), createdAt: ago(21), supplier: { name: "Lief", leadTimeDays: 7 } },
      { id: "po2", tenantId: "t", number: "PO-2", status: "ORDERED", orderedAt: ago(2), createdAt: ago(2), supplier: { name: "Lief", leadTimeDays: 7 } },
      { id: "po3", tenantId: "t", number: "PO-3", status: "RECEIVED", orderedAt: ago(40), createdAt: ago(40), supplier: { name: "Lief", leadTimeDays: 7 } },
    );
    H.T.stockLevel!.push({ id: "s1", tenantId: "t", onHand: -3, reserved: 0, product: { sku: "A" } }, { id: "s2", tenantId: "t", onHand: 5, reserved: 9, product: { sku: "B" } });
  });
  it("yalnızca geciken PO ve negatif stok için NEEDS_HUMAN olay açar; tekrar çalıştırmak çoğaltmaz", async () => {
    expect(await detectAttention({ now: NOW })).toEqual({ late: 1, broken: 1 });
    await detectAttention({ now: NOW });
    expect(H.T.incident).toHaveLength(2);
    expect(H.T.incident!.every((i) => i.status === "NEEDS_HUMAN" && i.nextRetryAt === null)).toBe(true);
    expect(H.T.incident!.map((i) => i.kind).sort()).toEqual(["STOCK_INCONSISTENT", "SUPPLIER_DELAY"]);
  });
  it("PO teslim alınınca / stok düzelince kendiliğinden RESOLVED (doğrulama)", async () => {
    await detectAttention({ now: NOW });
    expect(await verifyAttention({ now: NOW })).toBe(0); // henüz düzelmedi
    H.T.purchaseOrder![0]!.status = "RECEIVED"; H.T.stockLevel![0]!.onHand = 0;
    expect(await verifyAttention({ now: NOW })).toBe(2);
    expect(H.T.incident!.every((i) => i.status === "RESOLVED" && i.resolution === "condition_cleared")).toBe(true);
  });
  it("'Şimdi dene': düzelmediyse hata, düzeldiyse kapanır; IGNORED olan yeniden açılmaz", async () => {
    await detectAttention({ now: NOW });
    const id = H.T.incident!.find((i) => i.kind === "STOCK_INCONSISTENT")!.id;
    await expect(retryNow({ tenantId: "t", id, deps, now: NOW })).rejects.toMatchObject({ code: "incident_not_cleared" });
    H.T.stockLevel![0]!.onHand = 1;
    await retryNow({ tenantId: "t", id, deps, now: NOW });
    expect(H.T.incident!.find((i) => i.id === id)!.status).toBe("RESOLVED");
    const id2 = H.T.incident!.find((i) => i.kind === "SUPPLIER_DELAY")!.id;
    await ignoreIncident({ tenantId: "t", userId: "u", id: id2 });
    await detectAttention({ now: NOW });
    expect(H.T.incident!.find((i) => i.id === id2)!.status).toBe("IGNORED");
  });
  it("silinmiş kayıt = düzelmiş sayılır; bilinmeyen tür değil", async () => {
    expect(await attentionCleared({ tenantId: "t", kind: "STOCK_INCONSISTENT", entityId: "yok" })).toBe(true);
    expect(await attentionCleared({ tenantId: "t", kind: "WEBHOOK", entityId: "x" })).toBe(false);
  });
});

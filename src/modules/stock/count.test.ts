import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { warehouse: [], product: [], bundleComponent: [], stockLevel: [], stockMovement: [], stockCount: [], stockCountLine: [], customStatus: [], order: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) { if ("in" in v) return v.in.includes(r[k]); return true; }
    return v === undefined || r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === "object" && !(v instanceof Date) && "increment" in v ? (r[k] ?? 0) + v.increment : v; };
  const table = (n: string, defaults: () => R = () => ({})) => ({
    findMany: async ({ where = {}, take }: R = {}) => T[n]!.filter((r) => ok(r, where)).slice(0, take ?? 1e9).map((r) => ({ ...r })),
    findFirst: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? { ...r } : null; },
    findFirstOrThrow: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); if (!r) throw new Error("nf"); return { ...r }; },
    create: async ({ data }: R) => { const row = { id: `${n}${++seq}`, ...defaults(), ...data }; T[n]!.push(row); return { ...row }; },
    update: async ({ where, data }: R) => { const r = T[n]!.find((x) => ok(x, where.id ? { id: where.id } : where)); apply(r!, data); return { ...r }; },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((r) => ok(r, where)); h.forEach((r) => apply(r, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R) => { const h = T[n]!.filter((r) => ok(r, where)); T[n] = T[n]!.filter((r) => !h.includes(r)); return { count: h.length }; },
    upsert: async ({ where, create }: R) => { const k = where.productId_warehouseId; if (!T[n]!.find((x) => x.productId === k.productId && x.warehouseId === k.warehouseId)) T[n]!.push({ id: `${n}${++seq}`, onHand: 0, reserved: 0, version: 0, ...create }); },
  });
  const db: R = {};
  db.warehouse = table("warehouse"); db.product = table("product", () => ({ active: true })); db.bundleComponent = table("bundleComponent"); db.stockLevel = table("stockLevel", () => ({ onHand: 0, reserved: 0, version: 0 }));
  db.stockMovement = table("stockMovement"); db.stockCount = table("stockCount", () => ({ status: "OPEN" })); db.stockCountLine = table("stockCountLine", () => ({ counted: null }));
  db.customStatus = table("customStatus"); db.order = table("order");
  db.$queryRaw = async () => [];
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { applyCount, cancelCount, saveCounts, startCount } from "./count-service";
import { deleteCustomStatus, saveCustomStatus, setOrderCustomStatus } from "../orders/custom-status";

const owner = { role: "OWNER" as const };
const base = { tenantId: "t", actorId: "u", actor: owner, scope: null };
const seed = () => {
  H.T.warehouse!.push({ id: "w1", tenantId: "t" }, { id: "w2", tenantId: "t" });
  H.T.product!.push({ id: "pA", tenantId: "t", sku: "A", active: true }, { id: "pB", tenantId: "t", sku: "B", active: true }, { id: "pS", tenantId: "t", sku: "SET", active: true }, { id: "pX", tenantId: "t", sku: "X", active: false });
  H.T.bundleComponent!.push({ id: "b1", tenantId: "t", bundleId: "pS", componentId: "pA" });
  H.T.stockLevel!.push({ id: "l1", tenantId: "t", productId: "pA", warehouseId: "w1", onHand: 10, reserved: 2, version: 0 });
};
beforeEach(() => { for (const k of Object.keys(H.T)) H.T[k] = []; });

describe("envanter sayımı", () => {
  it("başlat: set ve pasif ürünler hariç, beklenen stok anlık görüntülenir; depo başına tek açık sayım", async () => {
    seed();
    const id = await startCount({ ...base, warehouseId: "w1" });
    expect(H.T.stockCountLine!.map((l) => [l.productId, l.expected]).sort()).toEqual([["pA", 10], ["pB", 0]]);
    await expect(startCount({ ...base, warehouseId: "w1" })).rejects.toMatchObject({ code: "count_open" });
    expect(await startCount({ ...base, warehouseId: "w2" })).not.toBe(id);
    await expect(startCount({ ...base, warehouseId: "nope" })).rejects.toMatchObject({ code: "not_found" });
  });
  it("yetki ve depo kapsamı: yetkisiz/kapsam dışı reddedilir", async () => {
    seed();
    await expect(startCount({ ...base, actor: { role: "ACCOUNTANT_READONLY" }, warehouseId: "w1" })).rejects.toThrow("Yetki yok");
    await expect(startCount({ ...base, scope: ["w2"], warehouseId: "w1" })).rejects.toBeTruthy();
    const id = await startCount({ ...base, warehouseId: "w1" });
    await expect(applyCount({ ...base, scope: ["w2"], countId: id })).rejects.toBeTruthy();
    await expect(saveCounts({ ...base, tenantId: "other", countId: id, entries: [] })).rejects.toMatchObject({ code: "not_found" });
  });
  it("kaydet: doğrulama; sayılmayan satır dokunulmaz; uygula mutlak stok yazar, ADJUST hareketi + denetim, rezerve değişmez", async () => {
    seed();
    const id = await startCount({ ...base, warehouseId: "w1" });
    await expect(saveCounts({ ...base, countId: id, entries: [{ productId: "pA", counted: -1 }] })).rejects.toMatchObject({ code: "count_value" });
    await expect(saveCounts({ ...base, countId: id, entries: [{ productId: "pA", counted: 1.5 }] })).rejects.toMatchObject({ code: "count_value" });
    await saveCounts({ ...base, countId: id, entries: [{ productId: "pA", counted: 7 }] }); // pB sayılmadı
    H.T.stockLevel![0]!.onHand = 11; // sayım sırasında +1 (drift) → mutlak değer esas
    const r = await applyCount({ ...base, countId: id });
    expect(r).toEqual({ changed: 1, netUnits: -4, affectedSkus: ["A"] });
    expect(H.T.stockLevel!.find((l) => l.productId === "pA")).toMatchObject({ onHand: 7, reserved: 2 });
    expect(H.T.stockLevel!.some((l) => l.productId === "pB")).toBe(false);
    expect(H.T.stockMovement).toHaveLength(1); expect(H.T.stockMovement![0]).toMatchObject({ type: "ADJUST", quantity: -4, productId: "pA" });
    expect(H.T.audit!.at(-1)).toMatchObject({ action: "stockcount.apply", payload: { changed: 1, netUnits: -4 } });
    expect(H.T.stockCount![0]).toMatchObject({ status: "APPLIED", changedLines: 1, netUnits: -4 });
  });
  it("ikinci uygulama/iptal/kayıt reddedilir (idempotent); iptal stoğa dokunmaz", async () => {
    seed();
    const id = await startCount({ ...base, warehouseId: "w1" });
    await saveCounts({ ...base, countId: id, entries: [{ productId: "pA", counted: 3 }] });
    await applyCount({ ...base, countId: id });
    for (const f of [() => applyCount({ ...base, countId: id }), () => cancelCount({ ...base, countId: id }), () => saveCounts({ ...base, countId: id, entries: [] })]) await expect(f()).rejects.toMatchObject({ code: "count_closed" });
    expect(H.T.stockMovement).toHaveLength(1);
    const id2 = await startCount({ ...base, warehouseId: "w1" });
    await saveCounts({ ...base, countId: id2, entries: [{ productId: "pA", counted: 99 }] });
    await cancelCount({ ...base, countId: id2 });
    expect(H.T.stockLevel!.find((l) => l.productId === "pA")!.onHand).toBe(3);
    await expect(applyCount({ ...base, countId: id2 })).rejects.toMatchObject({ code: "count_closed" });
  });
  it("hiç satır sayılmadıysa değişiklik yok", async () => {
    seed(); const id = await startCount({ ...base, warehouseId: "w1" });
    expect(await applyCount({ ...base, countId: id })).toEqual({ changed: 0, netUnits: 0, affectedSkus: [] });
  });
});

describe("özel sipariş durumları", () => {
  const w = { tenantId: "t", actorId: "u", actor: owner };
  it("kaydet (upsert), doğrulama, limit, yetki; sil", async () => {
    await expect(saveCustomStatus({ ...w, name: "x", color: "red" })).rejects.toMatchObject({ code: "cs_name" });
    await expect(saveCustomStatus({ ...w, name: "Wartet", color: "pink" })).rejects.toMatchObject({ code: "cs_color" });
    await expect(saveCustomStatus({ ...w, actor: { role: "MEMBER" }, name: "Wartet", color: "red" })).rejects.toThrow("Yetki yok");
    const id = await saveCustomStatus({ ...w, name: "Wartet", color: "red" });
    expect(await saveCustomStatus({ ...w, name: "Wartet", color: "blue" })).toBe(id);
    expect(H.T.customStatus).toHaveLength(1); expect(H.T.customStatus![0]!.color).toBe("blue");
    for (let i = 1; i < 20; i++) await saveCustomStatus({ ...w, name: `S${i}x`, color: "gray" });
    await expect(saveCustomStatus({ ...w, name: "Zuviel", color: "gray" })).rejects.toMatchObject({ code: "cs_limit" });
    await expect(deleteCustomStatus({ ...w, tenantId: "other", id })).rejects.toMatchObject({ code: "not_found" });
    await deleteCustomStatus({ ...w, id }); expect(H.T.customStatus).toHaveLength(19);
  });
  it("siparişe ata/kaldır; başka tenant'ın durumu/siparişi reddedilir", async () => {
    H.T.order!.push({ id: "o1", tenantId: "t", customStatusId: null }, { id: "o2", tenantId: "other", customStatusId: null });
    const id = await saveCustomStatus({ ...w, name: "Wartet", color: "red" });
    await setOrderCustomStatus({ ...w, actor: { role: "MEMBER" }, orderId: "o1", statusId: id });
    expect(H.T.order![0]!.customStatusId).toBe(id);
    await expect(setOrderCustomStatus({ ...w, orderId: "o2", statusId: id })).rejects.toMatchObject({ code: "not_found" });
    await expect(setOrderCustomStatus({ ...w, orderId: "o1", statusId: "zzz" })).rejects.toMatchObject({ code: "not_found" });
    await expect(setOrderCustomStatus({ ...w, actor: { role: "ACCOUNTANT_READONLY" }, orderId: "o1", statusId: null })).rejects.toThrow("Yetki yok");
    await setOrderCustomStatus({ ...w, orderId: "o1", statusId: null });
    expect(H.T.order![0]!.customStatusId).toBeNull();
  });
});

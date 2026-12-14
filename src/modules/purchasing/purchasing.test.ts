import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { supplier: [], supplierProduct: [], product: [], stockLevel: [], stockMovement: [], purchaseItem: [], purchaseOrder: [], bundleComponent: [], warehouse: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (k === "po") return ok(T.purchaseOrder!.find((p) => p.id === r.poId) ?? {}, v);
    if (k === "supplier") return ok(T.supplier!.find((p) => p.id === r.supplierId) ?? {}, v);
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(r[k]);
      if ("gte" in v) return r[k] >= v.gte;
      if ("startsWith" in v) return String(r[k]).startsWith(v.startsWith);
      return true;
    }
    return r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] ?? 0) + v.increment : v; };
  const table = (n: string) => ({
    findMany: async ({ where = {}, include }: R = {}) => T[n]!.filter((r) => ok(r, where)).map((r) => (include?.supplier ? { ...r, supplier: T.supplier!.find((s) => s.id === r.supplierId) } : include?.items ? { ...r, items: T.purchaseItem!.filter((i) => i.poId === r.id) } : r)),
    findFirst: async ({ where = {}, include }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? (include?.items ? { ...r, items: T.purchaseItem!.filter((i) => i.poId === r.id) } : r) : null; },
    count: async ({ where = {} }: R = {}) => T[n]!.filter((r) => ok(r, where)).length,
    create: async ({ data }: R) => {
      const { items, ...rest } = data; const row = { id: `${n}${++seq}`, status: n === "purchaseOrder" ? "DRAFT" : undefined, receivedQty: 0, active: true, ...rest }; T[n]!.push(row);
      if (items?.create) for (const it of items.create) T.purchaseItem!.push({ id: `pi${++seq}`, poId: row.id, receivedQty: 0, ...it });
      return row;
    },
    updateMany: async ({ where = {}, data }: R) => { const hit = T[n]!.filter((r) => ok(r, where)); hit.forEach((r) => apply(r, data)); return { count: hit.length }; },
    upsert: async ({ where, update, create }: R) => { const w = where.productId_warehouseId; const r = T[n]!.find((x) => x.productId === w.productId && x.warehouseId === w.warehouseId); if (r) apply(r, update); else T[n]!.push({ id: `${n}${++seq}`, reserved: 0, ...create }); },
    groupBy: async ({ where = {} }: R) => { const m = new Map<string, number>(); T[n]!.filter((r) => ok(r, where)).forEach((r) => m.set(r.productId, (m.get(r.productId) ?? 0) + r.quantity)); return [...m].map(([productId, q]) => ({ productId, _sum: { quantity: q } })); },
  });
  const db: R = {}; for (const n of ["supplier", "supplierProduct", "product", "stockLevel", "stockMovement", "purchaseItem", "purchaseOrder", "bundleComponent", "warehouse"]) db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  db.$executeRaw = async () => 0;
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { cancelOrder, compareSuppliers, createDraftsFromSuggestions, loadSuggestions, markOrdered, receiveOrder, saveSupplier, setSupplierPrice } from "./purchasing-service";

const NOW = new Date("2026-03-31T12:00:00Z");
const days = (n: number) => new Date(NOW.getTime() - n * 86400000);
const t = "t";
beforeEach(() => {
  for (const k of Object.keys(H.T)) H.T[k]!.length = 0;
  H.T.warehouse!.push({ id: "w1", tenantId: t, isDefault: true });
  H.T.product!.push({ id: "p1", tenantId: t, sku: "A", name: "Alpha", minStock: 0, active: true }, { id: "p2", tenantId: t, sku: "B", name: "Beta", minStock: 0, active: true }, { id: "p3", tenantId: t, sku: "BUN", name: "Bundle", minStock: 50, active: true });
  H.T.bundleComponent!.push({ tenantId: t, bundleId: "p3", componentId: "p1" });
  H.T.stockLevel!.push({ tenantId: t, productId: "p1", warehouseId: "w1", onHand: 10, reserved: 0 }, { tenantId: t, productId: "p2", warehouseId: "w1", onHand: 500, reserved: 0 });
  for (let i = 0; i < 30; i++) H.T.stockMovement!.push({ tenantId: t, productId: "p1", type: "SHIP", quantity: 1, createdAt: days(i + 0.5) });
  H.T.stockMovement!.push({ tenantId: t, productId: "p1", type: "SHIP", quantity: 99, createdAt: days(60) }); // pencere dışı
  H.T.stockMovement!.push({ tenantId: t, productId: "p1", type: "RECEIVE", quantity: 99, createdAt: days(1) }); // sevkiyat değil
});
const sup = async (name: string, price: number, lead = 7, moq = 1) => {
  const { id } = await saveSupplier({ tenantId: t, actorId: "u", name, leadTimeDays: lead });
  await setSupplierPrice({ tenantId: t, actorId: "u", supplierId: id, sku: "A", priceCents: price, minOrderQty: moq });
  return id;
};

describe("tedarikçi & fiyat", () => {
  it("doğrulama: ad, e-posta, teslim süresi", async () => {
    await expect(saveSupplier({ tenantId: t, actorId: "u", name: " ", leadTimeDays: 1 })).rejects.toMatchObject({ code: "supplier_name" });
    await expect(saveSupplier({ tenantId: t, actorId: "u", name: "X", email: "nope", leadTimeDays: 1 })).rejects.toMatchObject({ code: "supplier_email" });
    await expect(saveSupplier({ tenantId: t, actorId: "u", name: "X", leadTimeDays: -1 })).rejects.toMatchObject({ code: "supplier_lead" });
  });
  it("karşılaştırma: ucuzdan pahalıya; aynı fiyat güncellenir (çift satır yok)", async () => {
    const a = await sup("Pahalı", 500), b = await sup("Ucuz", 300, 10);
    await setSupplierPrice({ tenantId: t, actorId: "u", supplierId: a, sku: "A", priceCents: 250 });
    expect(H.T.supplierProduct).toHaveLength(2);
    const c = await compareSuppliers(t, "A");
    expect(c.map((x) => x.supplier)).toEqual(["Pahalı", "Ucuz"]);
    expect(c[1]!.leadTimeDays).toBe(10);
    await expect(setSupplierPrice({ tenantId: t, actorId: "u", supplierId: a, sku: "YOK", priceCents: 1 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("öneriler", () => {
  it("30 günlük SEVKİYATtan hız; pencere dışı/alım hareketi sayılmaz; paket ürün hariç; en ucuz tedarikçi", async () => {
    await sup("Pahalı", 500); await sup("Ucuz", 300, 10, 20);
    const s = await loadSuggestions(t, NOW);
    expect(s.map((x) => x.sku)).toEqual(["A"]); // B bol stoklu, BUN paket
    expect(s[0]).toMatchObject({ dailyRate: 1, supplier: "Ucuz", unitCents: 300, leadTimeDays: 10 });
    expect(s[0]!.qty % 20).toBe(0);
  });
  it("tedarikçisi olmayan ürün yine önerilir (supplier null)", async () => {
    const s = await loadSuggestions(t, NOW);
    expect(s[0]).toMatchObject({ sku: "A", supplierId: null });
  });
});

describe("taslak → sipariş → mal kabul", () => {
  it("taslak oluşturur, çift tıklamada ikinci taslak üretmez (taslak 'yolda' sayılır)", async () => {
    await sup("Ucuz", 300);
    const r1 = await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    expect(r1.created).toEqual([{ number: "PO-2026-0001", supplier: "Ucuz", lines: 1 }]);
    const r2 = await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    expect(r2.created).toEqual([]);
    expect(H.T.purchaseOrder).toHaveLength(1);
  });
  it("tedarikçisiz ürünler atlanır ve bildirilir", async () => {
    const r = await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    expect(r.created).toEqual([]);
    expect(r.skipped).toEqual(["A"]);
  });
  it("durum makinesi: yalnızca DRAFT sipariş verilir; kısmen/tam teslim; fazla teslimat reddedilir; stok artar", async () => {
    await sup("Ucuz", 300);
    await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    const po = H.T.purchaseOrder![0]!, item = H.T.purchaseItem![0]!;
    await expect(receiveOrder({ scope: null, tenantId: t, actorId: "u", id: po.id, lines: [{ itemId: item.id, qty: 1 }] })).rejects.toMatchObject({ code: "po_state" }); // henüz sipariş verilmedi
    await markOrdered({ tenantId: t, actorId: "u", id: po.id });
    await expect(markOrdered({ tenantId: t, actorId: "u", id: po.id })).rejects.toMatchObject({ code: "po_state" });
    // depo kapsamı: varsayılan depo kapsam dışındaysa mal kabul reddedilir, stok değişmez
    const before = H.T.stockLevel!.find((l) => l.productId === "p1")!.onHand;
    await expect(receiveOrder({ scope: ["baska-depo"], tenantId: t, actorId: "u", id: po.id, lines: [{ itemId: item.id, qty: 1 }] })).rejects.toMatchObject({ code: "warehouse_scope" });
    expect(H.T.stockLevel!.find((l) => l.productId === "p1")!.onHand).toBe(before);
    const total = item.quantity;
    await expect(receiveOrder({ scope: null, tenantId: t, actorId: "u", id: po.id, lines: [{ itemId: item.id, qty: total + 1 }] })).rejects.toMatchObject({ code: "po_over_receive" });
    const r1 = await receiveOrder({ scope: null, tenantId: t, actorId: "u", id: po.id, lines: [{ itemId: item.id, qty: 5 }] });
    expect(r1.status).toBe("PARTIAL");
    expect(H.T.stockLevel!.find((l) => l.productId === "p1")!.onHand).toBe(15);
    expect(H.T.stockMovement!.some((m) => m.type === "RECEIVE" && m.note === "PO-2026-0001" && m.quantity === 5)).toBe(true);
    await expect(cancelOrder({ tenantId: t, actorId: "u", id: po.id })).rejects.toMatchObject({ code: "po_state" }); // kısmen teslim: iptal yok
    const r2 = await receiveOrder({ scope: null, tenantId: t, actorId: "u", id: po.id, lines: [{ itemId: item.id, qty: total - 5 }] });
    expect(r2.status).toBe("RECEIVED");
    expect(H.T.audit!.map((a) => a.action)).toEqual(expect.arrayContaining(["purchase.draft", "purchase.order", "purchase.receive"]));
  });
  it("sipariş sonrası 'yolda' pozisyonu öneriyi düşürür; iptal edilince öneri geri gelir", async () => {
    await sup("Ucuz", 300);
    await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    const po = H.T.purchaseOrder![0]!;
    await markOrdered({ tenantId: t, actorId: "u", id: po.id });
    expect(await loadSuggestions(t, NOW)).toEqual([]);
    await cancelOrder({ tenantId: t, actorId: "u", id: po.id });
    expect((await loadSuggestions(t, NOW)).map((x) => x.sku)).toEqual(["A"]);
  });
  it("başka kiracı siparişine dokunamaz", async () => {
    await sup("Ucuz", 300);
    await createDraftsFromSuggestions({ tenantId: t, actorId: "u", now: NOW });
    await expect(markOrdered({ tenantId: "other", actorId: "x", id: H.T.purchaseOrder![0]!.id })).rejects.toMatchObject({ code: "po_state" });
  });
});

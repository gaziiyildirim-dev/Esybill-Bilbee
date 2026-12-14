import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { priceGroup: [], priceTier: [], product: [], customer: [], order: [], channel: [], warehouse: [], audit: [], reserved: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) { if ("in" in v) return v.in.includes(r[k]); return true; }
    return v === undefined || r[k] === v;
  });
  const table = (n: string, defaults: () => R = () => ({})) => ({
    findMany: async ({ where = {}, take }: R = {}) => T[n]!.filter((r) => ok(r, where)).slice(0, take ?? 1e9).map((r) => ({ ...r })),
    findFirst: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? { ...r } : null; },
    create: async ({ data }: R) => {
      const { items, ...rest } = data;
      if (n === "order" && T.order!.some((o) => o.tenantId === rest.tenantId && o.orderNumber === rest.orderNumber)) throw new Error("unique");
      const row = { id: `${n}${++seq}`, ...defaults(), ...rest, ...(items ? { items: items.create } : {}) }; T[n]!.push(row); return { ...row };
    },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((r) => ok(r, where)); h.forEach((r) => Object.assign(r, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R) => { const h = T[n]!.filter((r) => ok(r, where)); T[n] = T[n]!.filter((r) => !h.includes(r)); return { count: h.length }; },
  });
  const db: R = { priceGroup: table("priceGroup", () => ({ discountBp: 0 })), priceTier: table("priceTier"), product: table("product", () => ({ active: true, taxClass: "STANDARD", priceCents: 0 })), customer: table("customer", () => ({ priceGroupId: null, shippingAddress: null, billingAddress: { city: "X" } })), order: table("order"), channel: table("channel"), warehouse: table("warehouse") };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("../stock/stock-service", () => ({ reserve: async (_tx: unknown, a: any) => { H.T.reserved!.push(a); } }));
vi.mock("../webhooks/service", () => ({ emitEvent: async () => undefined }));

import { resolveUnitPrice, taxRateBpFor } from "./price";
import { computeMargin } from "./margin";
import { assignCustomerGroup, deletePriceGroup, priceFor, savePriceGroup, setProductCost, setTier } from "./pricing-service";
import { createManualOrder } from "../orders/manual-order";

const owner = { role: "OWNER" as const };
const base = { tenantId: "t", actorId: "u", actor: owner };
beforeEach(() => { for (const k of Object.keys(H.T)) H.T[k] = []; });

describe("fiyat çözümleme", () => {
  it("kademe > indirim > liste; en yüksek uygun kademe; yuvarlama", () => {
    const tiers = [{ minQty: 10, priceCents: 900 }, { minQty: 50, priceCents: 800 }];
    expect(resolveUnitPrice({ baseCents: 1000, tiers, qty: 5 })).toEqual({ priceCents: 1000, source: "base" });
    expect(resolveUnitPrice({ baseCents: 1000, tiers, qty: 10 })).toEqual({ priceCents: 900, source: "tier" });
    expect(resolveUnitPrice({ baseCents: 1000, tiers, qty: 49 })).toEqual({ priceCents: 900, source: "tier" });
    expect(resolveUnitPrice({ baseCents: 1000, tiers, qty: 500 })).toEqual({ priceCents: 800, source: "tier" });
    expect(resolveUnitPrice({ baseCents: 999, discountBp: 1000, qty: 1 })).toEqual({ priceCents: 899, source: "discount" }); // 899.1 → 899
    expect(resolveUnitPrice({ baseCents: 1000, discountBp: 1000, tiers, qty: 10 }).priceCents).toBe(900); // kademe indirimi ezer (sabit fiyat)
  });
  it("vergi oranı", () => { expect([taxRateBpFor("STANDARD"), taxRateBpFor("REDUCED"), taxRateBpFor("EXEMPT"), taxRateBpFor("OSS")]).toEqual([1900, 700, 0, 1900]); });
});

describe("marj", () => {
  const o = (items: any[], extra: object = {}) => ({ items, shippingCents: 0, shippingCostCents: 0, channelFeesCents: 0, ...extra });
  it("net gelir, maliyet, marj %; maliyeti bilinmeyen kalem marja katılmaz ve listelenir", () => {
    const r = computeMargin([o([{ sku: "A", name: "A", quantity: 2, unitGrossCents: 1190, taxRateBp: 1900 }, { sku: "B", name: "B", quantity: 1, unitGrossCents: 5000, taxRateBp: 1900 }])], new Map([["A", 600]]));
    const a = r.products.find((p) => p.sku === "A")!;
    expect(a).toMatchObject({ netRevenueCents: 2000, costCents: 1200, marginCents: 800, marginPct: 40 });
    expect(r.products.find((p) => p.sku === "B")).toMatchObject({ costCents: null, marginCents: null, marginPct: null });
    expect(r.missingCost).toEqual(["B"]);
    expect(r.totals).toMatchObject({ costedRevenueCents: 2000, itemMarginCents: 800, marginPct: 40 });
    expect(r.totals.netRevenueCents).toBe(2000 + 4202);
  });
  it("kargo (net, baskın KDV oranıyla), kargo maliyeti ve komisyon katkı payına işlenir", () => {
    const r = computeMargin([o([{ sku: "A", name: "A", quantity: 1, unitGrossCents: 11900, taxRateBp: 1900 }], { shippingCents: 595, shippingCostCents: 400, channelFeesCents: 300 })], new Map([["A", 6000]]));
    expect(r.totals).toMatchObject({ itemMarginCents: 4000, shippingNetCents: 500, shippingCostCents: 400, channelFeesCents: 300, contributionCents: 3800 });
  });
  it("boş dönem ve 0 gelir güvenli", () => { const r = computeMargin([], new Map()); expect(r.totals).toMatchObject({ orders: 0, marginPct: null, contributionCents: 0 }); });
});

describe("fiyat grupları", () => {
  it("doğrulama, yetki, upsert, silme; başka tenant'a erişim yok", async () => {
    await expect(savePriceGroup({ ...base, name: "x", discountBp: 0 })).rejects.toMatchObject({ code: "pg_name" });
    await expect(savePriceGroup({ ...base, name: "Händler", discountBp: 9500 })).rejects.toMatchObject({ code: "pg_discount" });
    await expect(savePriceGroup({ ...base, actor: { role: "ACCOUNTANT_READONLY" }, name: "Händler", discountBp: 1000 })).rejects.toThrow("Yetki yok");
    const id = await savePriceGroup({ ...base, name: "Händler", discountBp: 1000 });
    expect(await savePriceGroup({ ...base, name: "Händler", discountBp: 1500 })).toBe(id);
    expect(H.T.priceGroup).toHaveLength(1); expect(H.T.priceGroup![0]!.discountBp).toBe(1500);
    await expect(deletePriceGroup({ ...base, tenantId: "other", id })).rejects.toMatchObject({ code: "not_found" });
    await deletePriceGroup({ ...base, id }); expect(H.T.priceGroup).toHaveLength(0);
  });
  it("kademe + müşteri ataması → priceFor; maliyet kaydı", async () => {
    H.T.product!.push({ id: "p1", tenantId: "t", sku: "A", name: "A", priceCents: 1000, active: true, taxClass: "STANDARD" });
    H.T.customer!.push({ id: "c1", tenantId: "t", name: "K" });
    const g = await savePriceGroup({ ...base, name: "Händler", discountBp: 1000 });
    await setTier({ ...base, groupId: g, sku: "A", minQty: 10, priceCents: 700 });
    await setTier({ ...base, groupId: g, sku: "A", minQty: 10, priceCents: 750 }); // upsert
    expect(H.T.priceTier).toHaveLength(1);
    await expect(setTier({ ...base, groupId: g, sku: "NOPE", minQty: 1, priceCents: 1 })).rejects.toMatchObject({ code: "not_found" });
    await expect(setTier({ ...base, groupId: g, sku: "A", minQty: 0, priceCents: 1 })).rejects.toMatchObject({ code: "pg_qty" });
    expect(await priceFor({ tenantId: "t", customerId: "c1", sku: "A", qty: 1 })).toEqual({ priceCents: 1000, source: "base" }); // grup yok
    await assignCustomerGroup({ ...base, customerId: "c1", groupId: g });
    expect(await priceFor({ tenantId: "t", customerId: "c1", sku: "A", qty: 1 })).toEqual({ priceCents: 900, source: "discount" });
    expect(await priceFor({ tenantId: "t", customerId: "c1", sku: "A", qty: 10 })).toEqual({ priceCents: 750, source: "tier" });
    await expect(assignCustomerGroup({ ...base, customerId: "c1", groupId: "nope" })).rejects.toMatchObject({ code: "not_found" });
    await setProductCost({ ...base, sku: "A", costCents: 400 }); expect(H.T.product![0]!.costCents).toBe(400);
    await expect(setProductCost({ ...base, sku: "A", costCents: -1 })).rejects.toMatchObject({ code: "pg_price" });
  });
});

describe("elle sipariş", () => {
  const seed = () => {
    H.T.warehouse!.push({ id: "w1", tenantId: "t", isDefault: true });
    H.T.product!.push({ id: "p1", tenantId: "t", sku: "A", name: "Alpha", priceCents: 1000, active: true, taxClass: "STANDARD" }, { id: "p2", tenantId: "t", sku: "R", name: "Reduced", priceCents: 500, active: true, taxClass: "REDUCED" }, { id: "p3", tenantId: "t", sku: "OFF", name: "Off", priceCents: 1, active: false, taxClass: "STANDARD" });
    H.T.customer!.push({ id: "c1", tenantId: "t", name: "Kunde", priceGroupId: "g1" });
    H.T.priceGroup!.push({ id: "g1", tenantId: "t", name: "Händler", discountBp: 1000 });
    H.T.priceTier!.push({ id: "t1", tenantId: "t", groupId: "g1", productId: "p1", minQty: 10, priceCents: 700 });
  };
  it("fiyat grubundan sunucuda fiyatlanır, satırlar birleşir, stok rezerve edilir, MANUAL kanal oluşur, denetim yazılır", async () => {
    seed();
    const r = await createManualOrder({ ...base, customerId: "c1", lines: [{ sku: "A", quantity: 6 }, { sku: "A", quantity: 4 }, { sku: "R", quantity: 2 }], shippingCents: 490, now: new Date("2026-03-05T10:00:00Z") });
    const o = H.T.order![0]!;
    expect(o.items).toEqual([{ productId: "p1", sku: "A", name: "Alpha", quantity: 10, unitPriceCents: 700, taxRateBp: 1900 }, { productId: "p2", sku: "R", name: "Reduced", quantity: 2, unitPriceCents: 450, taxRateBp: 700 }]);
    expect(r.totalCents).toBe(7000 + 900 + 490); expect(o.totalCents).toBe(r.totalCents);
    expect(o.orderNumber).toMatch(/^MAN-260305-[0-9A-F]{6}$/);
    expect(H.T.channel).toHaveLength(1); expect(H.T.channel![0]).toMatchObject({ type: "MANUAL" });
    expect(H.T.reserved).toHaveLength(2); expect(H.T.audit![0]).toMatchObject({ action: "order.manual" });
    expect(r.affectedSkus.sort()).toEqual(["A", "R"]);
  });
  it("doğrulama: yetki, boş/aşırı satır, geçersiz adet, bilinmeyen/pasif SKU, başka tenant müşterisi; hiçbir şey yazılmaz", async () => {
    seed();
    const call = (o: object) => createManualOrder({ ...base, customerId: "c1", lines: [{ sku: "A", quantity: 1 }], ...o });
    await expect(call({ actor: { role: "ACCOUNTANT_READONLY" } })).rejects.toThrow("Yetki yok");
    await expect(call({ lines: [] })).rejects.toMatchObject({ code: "manual_lines" });
    await expect(call({ lines: [{ sku: "A", quantity: 0 }] })).rejects.toMatchObject({ code: "manual_qty" });
    await expect(call({ lines: [{ sku: "A", quantity: 1.5 }] })).rejects.toMatchObject({ code: "manual_qty" });
    await expect(call({ lines: [{ sku: "NOPE", quantity: 1 }] })).rejects.toMatchObject({ code: "manual_sku" });
    await expect(call({ lines: [{ sku: "OFF", quantity: 1 }] })).rejects.toMatchObject({ code: "manual_sku" });
    await expect(call({ tenantId: "other" })).rejects.toMatchObject({ code: "not_found" });
    await expect(call({ shippingCents: -1 })).rejects.toMatchObject({ code: "manual_shipping" });
    expect(H.T.order).toHaveLength(0); expect(H.T.reserved).toHaveLength(0);
  });
});

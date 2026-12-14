import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { purchaseOrder: [], purchaseItem: [], supplier: [], tenant: [], product: [], supplierProduct: [], audit: [] };
  const ok = (r: R, w: R) => Object.entries(w).every(([k, v]) => (v && typeof v === "object" && "in" in v ? v.in.includes(r[k]) : r[k] === v));
  const db: R = {
    purchaseOrder: {
      findFirst: async ({ where }: R) => { const r = T.purchaseOrder!.find((x) => ok(x, where)); return r ? { ...r, items: T.purchaseItem!.filter((i) => i.poId === r.id), supplier: T.supplier!.find((s) => s.id === r.supplierId) } : null; },
      updateMany: async ({ where, data }: R) => { const h = T.purchaseOrder!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    },
    tenant: { findFirst: async ({ where }: R) => T.tenant!.find((x) => ok(x, where)) ?? null },
    product: { findMany: async ({ where }: R) => T.product!.filter((x) => ok(x, where)) },
    supplierProduct: { findMany: async ({ where }: R) => T.supplierProduct!.filter((x) => ok(x, where)) },
  };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { sendPurchaseOrder } from "./purchasing-service";
import { poTotalCents, renderPoPdf } from "./po-document";

const sent: any[] = [];
const sender = { send: async (m: any) => { sent.push(m); return { messageId: "m1" }; } };
const failing = { send: async () => { throw new Error("smtp down"); } };
beforeEach(() => {
  for (const k of Object.keys(H.T)) H.T[k]!.length = 0; sent.length = 0;
  H.T.tenant!.push({ id: "t", name: "Demo", legalName: "Demo GmbH", address: { line1: "Weg 1", postalCode: "10115", city: "Berlin" }, vatId: "DE1", contactEmail: "info@d.test" });
  H.T.supplier!.push({ id: "s1", tenantId: "t", name: "Lieferant ÄÖÜ", email: "l@x.test" }, { id: "s2", tenantId: "t", name: "Ohne", email: null });
  H.T.product!.push({ id: "p1", tenantId: "t", sku: "A", name: "Tasse" });
  H.T.supplierProduct!.push({ tenantId: "t", supplierId: "s1", productId: "p1", supplierSku: "L-9" });
  H.T.purchaseOrder!.push({ id: "o1", tenantId: "t", number: "PO-2026-0001", supplierId: "s1", status: "DRAFT" }, { id: "o2", tenantId: "t", number: "PO-2026-0002", supplierId: "s2", status: "DRAFT" }, { id: "o3", tenantId: "t", number: "PO-2026-0003", supplierId: "s1", status: "RECEIVED" });
  H.T.purchaseItem!.push({ id: "i1", poId: "o1", productId: "p1", quantity: 6, unitCents: 600 });
});

describe("tedarikçi siparişi gönderimi", () => {
  it("PDF ekli e-posta gider; DRAFT → ORDERED; denetim kaydı", async () => {
    const r = await sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o1", sender });
    expect(r.ordered).toBe(true);
    expect(H.T.purchaseOrder![0]!.status).toBe("ORDERED");
    expect(sent[0].to).toBe("l@x.test");
    expect(sent[0].attachments[0].contentType).toBe("application/pdf");
    expect(Buffer.from(sent[0].attachments[0].content.slice(0, 4)).toString()).toBe("%PDF");
    expect(H.T.audit![0]).toMatchObject({ action: "purchase.sent" });
  });
  it("tekrar gönderim durum değiştirmez", async () => {
    await sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o1", sender });
    const r = await sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o1", sender });
    expect(r.ordered).toBe(false); expect(sent).toHaveLength(2);
  });
  it("e-postası olmayan tedarikçi, tamamlanmış sipariş, başka kiracı reddedilir", async () => {
    await expect(sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o2", sender })).rejects.toMatchObject({ code: "supplier_no_email" });
    await expect(sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o3", sender })).rejects.toMatchObject({ code: "po_state" });
    await expect(sendPurchaseOrder({ tenantId: "x", actorId: "u", id: "o1", sender })).rejects.toMatchObject({ code: "not_found" });
  });
  it("e-posta başarısızsa sipariş DRAFT kalır, denetim yazılmaz", async () => {
    await expect(sendPurchaseOrder({ tenantId: "t", actorId: "u", id: "o1", sender: failing })).rejects.toThrow("smtp down");
    expect(H.T.purchaseOrder![0]!.status).toBe("DRAFT"); expect(H.T.audit).toHaveLength(0);
  });
  it("toplam ve çok sayfalı PDF", async () => {
    expect(poTotalCents([{ qty: 3, unitCents: 199 }, { qty: 2, unitCents: 50 }])).toBe(697);
    const lines = Array.from({ length: 80 }, (_, i) => ({ sku: `S${i}`, name: "Ürün 产品 منتج", qty: 1, unitCents: 100 }));
    const pdf = await renderPoPdf({ number: "PO-1", date: new Date(), buyer: { name: "B" }, supplier: { name: "S" }, lines });
    expect(pdf.length).toBeGreaterThan(2000);
  });
});

import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { suggestReorder, type Forecast } from "./forecast";

const WINDOW_DAYS = 30;
const OPEN: ("DRAFT" | "ORDERED" | "PARTIAL")[] = ["DRAFT", "ORDERED", "PARTIAL"];
const int = (v: number, min: number, max: number, code: string) => { if (!Number.isInteger(v) || v < min || v > max) throw new AppError(code); return v; };

export async function saveSupplier(a: { tenantId: string; actorId: string; id?: string; name: string; email?: string; phone?: string; vatId?: string; leadTimeDays: number; notes?: string }) {
  const name = a.name.trim();
  if (!name || name.length > 120) throw new AppError("supplier_name");
  const email = a.email?.trim() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("supplier_email");
  const data = { name, email, phone: a.phone?.trim().slice(0, 40) || null, vatId: a.vatId?.trim().slice(0, 30) || null, leadTimeDays: int(a.leadTimeDays, 0, 365, "supplier_lead"), notes: a.notes?.trim().slice(0, 500) || null };
  return prismaBase.$transaction(async (tx) => {
    let id = a.id;
    if (id) {
      const r = await tx.supplier.updateMany({ where: { id, tenantId: a.tenantId }, data });
      if (!r.count) throw new AppError("not_found");
    } else {
      id = (await tx.supplier.create({ data: { tenantId: a.tenantId, ...data } })).id;
    }
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: a.id ? "supplier.update" : "supplier.create", entity: "Supplier", entityId: id, payload: { name } });
    return { id };
  });
}

export async function setSupplierPrice(a: { tenantId: string; actorId: string; supplierId: string; sku: string; priceCents: number; minOrderQty?: number; leadTimeDays?: number | null; supplierSku?: string }) {
  const [sup, prod] = await Promise.all([
    prismaBase.supplier.findFirst({ where: { id: a.supplierId, tenantId: a.tenantId } }),
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.sku.trim() } }),
  ]);
  if (!sup || !prod) throw new AppError("not_found");
  const data = { priceCents: int(a.priceCents, 0, 100_000_000, "price_invalid"), minOrderQty: int(a.minOrderQty ?? 1, 1, 1_000_000, "qty_invalid"), leadTimeDays: a.leadTimeDays == null ? null : int(a.leadTimeDays, 0, 365, "supplier_lead"), supplierSku: a.supplierSku?.trim().slice(0, 60) || null };
  const ex = await prismaBase.supplierProduct.findFirst({ where: { tenantId: a.tenantId, supplierId: sup.id, productId: prod.id } });
  if (ex) await prismaBase.supplierProduct.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data });
  else await prismaBase.supplierProduct.create({ data: { tenantId: a.tenantId, supplierId: sup.id, productId: prod.id, ...data } });
}

/** Tedarikçi karşılaştırma: bir ürün için fiyat (artan), asgari miktar, teslim süresi. */
export async function compareSuppliers(tenantId: string, sku: string) {
  const prod = await prismaBase.product.findFirst({ where: { tenantId, sku } });
  if (!prod) throw new AppError("not_found");
  const rows = await prismaBase.supplierProduct.findMany({ where: { tenantId, productId: prod.id }, include: { supplier: true } });
  return rows.filter((r) => r.supplier.active).map((r) => ({ supplierId: r.supplierId, supplier: r.supplier.name, priceCents: r.priceCents, minOrderQty: r.minOrderQty, leadTimeDays: r.leadTimeDays ?? r.supplier.leadTimeDays })).sort((x, y) => x.priceCents - y.priceCents || x.leadTimeDays - y.leadTimeDays);
}

export interface Suggestion extends Forecast { productId: string; sku: string; name: string; available: number; incoming: number; supplierId: string | null; supplier: string | null; unitCents: number | null; leadTimeDays: number }

/** Tüm aktif (paket olmayan) ürünler için öneriler; yalnızca sipariş gerekenler. Taslak/açık siparişler "yolda" sayılır → çift öneri yok. */
export async function loadSuggestions(tenantId: string, now = new Date()): Promise<Suggestion[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86400000);
  const [products, levels, sold, open, prices, bundles] = await Promise.all([
    prismaBase.product.findMany({ where: { tenantId, active: true }, select: { id: true, sku: true, name: true, minStock: true } }),
    prismaBase.stockLevel.findMany({ where: { tenantId }, select: { productId: true, onHand: true, reserved: true } }),
    prismaBase.stockMovement.groupBy({ by: ["productId"], where: { tenantId, type: "SHIP", createdAt: { gte: since } }, _sum: { quantity: true } }),
    prismaBase.purchaseItem.findMany({ where: { tenantId, po: { status: { in: OPEN } } }, select: { productId: true, quantity: true, receivedQty: true } }),
    prismaBase.supplierProduct.findMany({ where: { tenantId, supplier: { active: true } }, include: { supplier: true } }),
    prismaBase.bundleComponent.findMany({ where: { tenantId }, select: { bundleId: true } }),
  ]);
  const bundleIds = new Set(bundles.map((b) => b.bundleId));
  const avail = new Map<string, number>(), soldBy = new Map<string, number>(), inc = new Map<string, number>();
  for (const l of levels) avail.set(l.productId, (avail.get(l.productId) ?? 0) + l.onHand - l.reserved);
  for (const s of sold) soldBy.set(s.productId, s._sum.quantity ?? 0);
  for (const i of open) inc.set(i.productId, (inc.get(i.productId) ?? 0) + Math.max(0, i.quantity - i.receivedQty));
  const best = new Map<string, (typeof prices)[number]>();
  for (const p of prices) { const c = best.get(p.productId); if (!c || p.priceCents < c.priceCents) best.set(p.productId, p); }
  const out: Suggestion[] = [];
  for (const p of products) {
    if (bundleIds.has(p.id)) continue; // paket ürünün stoğu bileşenlerinden gelir
    const b = best.get(p.id);
    const lead = b ? (b.leadTimeDays ?? b.supplier.leadTimeDays) : 7;
    const available = avail.get(p.id) ?? 0, incoming = inc.get(p.id) ?? 0;
    const f = suggestReorder({ sold: soldBy.get(p.id) ?? 0, windowDays: WINDOW_DAYS, available, incoming, leadTimeDays: lead, minStock: p.minStock, minOrderQty: b?.minOrderQty });
    if (f.qty > 0) out.push({ ...f, productId: p.id, sku: p.sku, name: p.name, available, incoming, supplierId: b?.supplierId ?? null, supplier: b?.supplier.name ?? null, unitCents: b?.priceCents ?? null, leadTimeDays: lead });
  }
  const rank = { critical: 0, soon: 1, ok: 2 } as const;
  return out.sort((x, y) => rank[x.urgency] - rank[y.urgency] || x.sku.localeCompare(y.sku));
}

async function nextNumber(tx: Parameters<Parameters<typeof prismaBase.$transaction>[0]>[0], tenantId: string, now: Date) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"po:" + tenantId}))`;
  const year = now.getUTCFullYear();
  const n = await tx.purchaseOrder.count({ where: { tenantId, number: { startsWith: `PO-${year}-` } } });
  return `PO-${year}-${String(n + 1).padStart(4, "0")}`;
}

/** Önerilerden tedarikçi başına TASLAK sipariş. Tedarikçisi olmayan ürünler atlanır (döner). Aynı ürün için açık taslak varsa öneri zaten çıkmaz. */
export async function createDraftsFromSuggestions(a: { tenantId: string; actorId: string; skus?: string[]; now?: Date }) {
  const now = a.now ?? new Date();
  const sug = (await loadSuggestions(a.tenantId, now)).filter((s) => !a.skus || a.skus.includes(s.sku));
  const withSup = sug.filter((s) => s.supplierId && s.unitCents != null);
  const skipped = sug.filter((s) => !s.supplierId).map((s) => s.sku);
  const bySup = new Map<string, Suggestion[]>();
  for (const s of withSup) bySup.set(s.supplierId!, [...(bySup.get(s.supplierId!) ?? []), s]);
  const created: { number: string; supplier: string; lines: number }[] = [];
  for (const [supplierId, rows] of bySup) {
    await prismaBase.$transaction(async (tx) => {
      const number = await nextNumber(tx, a.tenantId, now);
      const po = await tx.purchaseOrder.create({ data: { tenantId: a.tenantId, number, supplierId, createdById: a.actorId, items: { create: rows.map((r) => ({ tenantId: a.tenantId, productId: r.productId, quantity: r.qty, unitCents: r.unitCents! })) } } });
      await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "purchase.draft", entity: "PurchaseOrder", entityId: po.id, payload: { number, lines: rows.length } });
      created.push({ number, supplier: rows[0]!.supplier!, lines: rows.length });
    });
  }
  return { created, skipped };
}

export async function markOrdered(a: { tenantId: string; actorId: string; id: string; now?: Date }) {
  const r = await prismaBase.purchaseOrder.updateMany({ where: { id: a.id, tenantId: a.tenantId, status: "DRAFT" }, data: { status: "ORDERED", orderedAt: a.now ?? new Date() } });
  if (!r.count) throw new AppError("po_state");
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "purchase.order", entity: "PurchaseOrder", entityId: a.id, payload: {} }); });
}

export async function cancelOrder(a: { tenantId: string; actorId: string; id: string }) {
  const items = await prismaBase.purchaseItem.findMany({ where: { tenantId: a.tenantId, poId: a.id } });
  if (items.some((i) => i.receivedQty > 0)) throw new AppError("po_state"); // kısmen teslim alınmışsa iptal yok
  const r = await prismaBase.purchaseOrder.updateMany({ where: { id: a.id, tenantId: a.tenantId, status: { in: ["DRAFT", "ORDERED"] } }, data: { status: "CANCELLED" } });
  if (!r.count) throw new AppError("po_state");
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "purchase.cancel", entity: "PurchaseOrder", entityId: a.id, payload: {} }); });
}

/** Mal kabul: kalem başına miktar; fazla teslimat reddedilir; stok + hareket + denetim aynı işlemde; çift tıklama güvenli (iyimser kilit). */
export async function receiveOrder(a: { tenantId: string; actorId: string; id: string; lines: { itemId: string; qty: number }[]; warehouseId?: string; scope: import("../core/scope").WhScope }) {
  const lines = a.lines.filter((l) => l.qty > 0);
  if (!lines.length) throw new AppError("qty_invalid");
  return prismaBase.$transaction(async (tx) => {
    const po = await tx.purchaseOrder.findFirst({ where: { id: a.id, tenantId: a.tenantId, status: { in: ["ORDERED", "PARTIAL"] } }, include: { items: true } });
    if (!po) throw new AppError("po_state");
    const wh = await tx.warehouse.findFirst({ where: { tenantId: a.tenantId, ...(a.warehouseId ? { id: a.warehouseId } : { isDefault: true }) } });
    if (!wh) throw new AppError("not_found");
    (await import("../core/scope")).assertWarehouse(a.scope, wh.id);
    for (const l of lines) {
      int(l.qty, 1, 1_000_000, "qty_invalid");
      const it = po.items.find((x) => x.id === l.itemId);
      if (!it) throw new AppError("not_found");
      if (l.qty > it.quantity - it.receivedQty) throw new AppError("po_over_receive", { open: it.quantity - it.receivedQty });
      const c = await tx.purchaseItem.updateMany({ where: { id: it.id, tenantId: a.tenantId, receivedQty: it.receivedQty }, data: { receivedQty: { increment: l.qty } } });
      if (!c.count) throw new AppError("po_state");
      await tx.stockLevel.upsert({ where: { productId_warehouseId: { productId: it.productId, warehouseId: wh.id } }, update: { onHand: { increment: l.qty }, version: { increment: 1 } }, create: { tenantId: a.tenantId, productId: it.productId, warehouseId: wh.id, onHand: l.qty } });
      await tx.stockMovement.create({ data: { tenantId: a.tenantId, productId: it.productId, warehouseId: wh.id, type: "RECEIVE", quantity: l.qty, note: po.number } });
    }
    const after = await tx.purchaseItem.findMany({ where: { tenantId: a.tenantId, poId: po.id } });
    const status = after.every((i) => i.receivedQty >= i.quantity) ? "RECEIVED" : "PARTIAL";
    await tx.purchaseOrder.updateMany({ where: { id: po.id, tenantId: a.tenantId }, data: { status } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "purchase.receive", entity: "PurchaseOrder", entityId: po.id, payload: { number: po.number, lines: lines.length, status } });
    return { status, number: po.number };
  });
}

/** PO'yu tedarikçiye PDF ekiyle e-postalar. DRAFT ise ORDERED'a geçirir (gönderim başarılıysa). ORDERED/PARTIAL için tekrar gönderim serbest. */
export async function sendPurchaseOrder(a: { tenantId: string; actorId: string; id: string; sender: import("../email/types").EmailSender; now?: Date }) {
  const po = await prismaBase.purchaseOrder.findFirst({ where: { id: a.id, tenantId: a.tenantId }, include: { items: true, supplier: true } });
  if (!po) throw new AppError("not_found");
  if (!["DRAFT", "ORDERED", "PARTIAL"].includes(po.status)) throw new AppError("po_state");
  if (!po.supplier.email) throw new AppError("supplier_no_email");
  const [tenant, products, links] = await Promise.all([
    prismaBase.tenant.findFirst({ where: { id: a.tenantId } }),
    prismaBase.product.findMany({ where: { tenantId: a.tenantId, id: { in: po.items.map((i) => i.productId) } }, select: { id: true, sku: true, name: true } }),
    prismaBase.supplierProduct.findMany({ where: { tenantId: a.tenantId, supplierId: po.supplierId }, select: { productId: true, supplierSku: true } }),
  ]);
  if (!tenant) throw new AppError("not_found");
  const addr = (tenant.address ?? {}) as { line1?: string; postalCode?: string; city?: string };
  const pm = new Map(products.map((p) => [p.id, p])), sm = new Map(links.map((l) => [l.productId, l.supplierSku]));
  const lines = po.items.map((i) => ({ sku: pm.get(i.productId)?.sku ?? "?", name: pm.get(i.productId)?.name ?? "?", supplierSku: sm.get(i.productId) ?? null, qty: i.quantity, unitCents: i.unitCents }));
  const { renderPoPdf, poTotalCents } = await import("./po-document");
  const pdf = await renderPoPdf({
    number: po.number, date: a.now ?? new Date(), note: po.note, supplier: { name: po.supplier.name, email: po.supplier.email, vatId: po.supplier.vatId }, lines,
    buyer: { name: tenant.legalName ?? tenant.name, ...addr, vatId: tenant.vatId, email: tenant.contactEmail, phone: tenant.contactPhone },
  });
  const buyerName = tenant.legalName ?? tenant.name;
  const { messageId } = await a.sender.send({
    to: po.supplier.email, replyTo: tenant.contactEmail ?? undefined, subject: `Bestellung ${po.number} – ${buyerName}`,
    text: `Guten Tag,\n\nanbei unsere Bestellung ${po.number} (Gesamt netto ${(poTotalCents(lines) / 100).toFixed(2)} EUR). Bitte bestätigen Sie den Eingang und den Liefertermin.\n\nDear supplier, please find our purchase order ${po.number} attached; kindly confirm receipt and delivery date.\n\n${buyerName}`,
    attachments: [{ filename: `Bestellung-${po.number}.pdf`, content: pdf, contentType: "application/pdf" }],
  });
  const flip = po.status === "DRAFT";
  await prismaBase.$transaction(async (tx) => {
    if (flip) await tx.purchaseOrder.updateMany({ where: { id: po.id, tenantId: a.tenantId, status: "DRAFT" }, data: { status: "ORDERED", orderedAt: a.now ?? new Date() } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "purchase.sent", entity: "PurchaseOrder", entityId: po.id, payload: { to: po.supplier.email, number: po.number, messageId, ordered: flip } });
  });
  return { messageId, ordered: flip };
}

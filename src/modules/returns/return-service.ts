import type { Prisma } from "@prisma/client";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { returnToStock } from "../stock/stock-service";
import { partialCreditNote, type IssueDeps } from "../invoicing/issue";
import { planReturn, picksForCredit, type ReturnPick } from "./plan";

/**
 * İade: (1) kalan adet doğrulaması, (2) tek transaction'da İade kaydı + stok girişi + sipariş durumu + audit,
 * (3) isteğe bağlı: ilgili faturaya kısmi alacak dekontu (kendi transaction'ı). (3) başarısız olursa iade kaydı kalır; creditError döner.
 */
export async function registerReturn(a: {
  tenantId: string; actorId: string; orderId: string; picks: ReturnPick[]; reason: string; restock: boolean; refund: boolean; deps: IssueDeps;
}) {
  const { tenantId } = a;
  const order = await prismaBase.order.findFirst({ where: { id: a.orderId, tenantId }, include: { items: true } });
  if (!order) throw new AppError("not_found");
  if (!a.reason.trim()) throw new AppError("return_reason");
  const prev = await prismaBase.return.findMany({ where: { tenantId, orderId: order.id } });
  const already = new Map<string, number>();
  for (const r of prev) for (const it of r.items as { orderItemId: string; quantity: number }[]) already.set(it.orderItemId, (already.get(it.orderItemId) ?? 0) + it.quantity);
  const plan = planReturn(order.items.map((i) => ({ id: i.id, sku: i.sku, quantity: i.quantity })), already, a.picks);

  const wh = a.restock ? await prismaBase.warehouse.findFirst({ where: { tenantId }, orderBy: { id: "asc" } }) : null;
  if (a.restock && !wh) throw new AppError("no_warehouse");

  const ret = await prismaBase.$transaction(async (tx) => {
    const row = await tx.return.create({
      data: { tenantId, orderId: order.id, reason: a.reason.trim(), restock: a.restock, items: plan.items as unknown as Prisma.InputJsonValue, createdBy: a.actorId },
    });
    if (a.restock && wh) {
      for (const it of plan.items) {
        const productId = order.items.find((i) => i.id === it.orderItemId)?.productId;
        if (productId) await returnToStock(tx, { tenantId, productId, warehouseId: wh.id, quantity: it.quantity, orderId: order.id });
      }
    }
    if (plan.fullyReturned) await tx.order.updateMany({ where: { id: order.id, tenantId }, data: { status: "RETURNED" } });
    await appendAudit(tx, { tenantId, actorId: a.actorId, action: "order.return", entity: "Return", entityId: row.id, payload: { orderId: order.id, items: plan.items, restock: a.restock } });
    return row;
  });

  let creditNoteNumber: string | null = null, creditError: string | null = null;
  if (a.refund) {
    try {
      const inv = await prismaBase.invoice.findFirst({ where: { tenantId, orderId: order.id, kind: "INVOICE", isAdvance: false, status: "ISSUED" }, include: { lines: true }, orderBy: { createdAt: "desc" } });
      if (!inv) throw new AppError("return_no_invoice");
      const cn = await partialCreditNote({
        tenantId, actorId: a.actorId, invoiceId: inv.id, reason: a.reason, deps: a.deps,
        picks: picksForCredit(inv.lines, plan.items),
      });
      await prismaBase.return.updateMany({ where: { id: ret.id, tenantId }, data: { creditNoteId: cn.invoiceId } });
      creditNoteNumber = cn.number;
    } catch (e) { creditError = e instanceof AppError ? e.code : "unknown"; }
  }
  return { returnId: ret.id, fullyReturned: plan.fullyReturned, creditNoteNumber, creditError };
}

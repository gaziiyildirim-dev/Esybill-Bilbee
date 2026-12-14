import { prismaBase } from "../core/tenant-db";
import { loadOpenInvoices } from "../payments/payment-service";
import { averageDelayDays, buildCashflow, type CashForecast } from "./cashflow";

export const PO_PAYMENT_TERMS_DAYS = 30; // varsayım: tedarikçi faturası teslimattan 30 gün sonra ödenir

export async function loadCashflow(tenantId: string, now = new Date(), weeks = 13): Promise<CashForecast & { poPaymentDays: number }> {
  const since = new Date(now.getTime() - 180 * 86400000);
  const [open, paid, pos] = await Promise.all([
    loadOpenInvoices(tenantId),
    prismaBase.payment.findMany({ where: { tenantId, matchStatus: "MATCHED", invoiceId: { not: null }, bookedAt: { gte: since } }, select: { invoiceId: true, bookedAt: true }, take: 2000 }),
    prismaBase.purchaseOrder.findMany({ where: { tenantId, status: { in: ["ORDERED", "PARTIAL"] } }, include: { items: true, supplier: { select: { leadTimeDays: true } } }, take: 500 }),
  ]);
  const ids = [...new Set(paid.map((p) => p.invoiceId!))];
  const invs = ids.length ? await prismaBase.invoice.findMany({ where: { tenantId, id: { in: ids }, dueDate: { not: null } }, select: { id: true, dueDate: true } }) : [];
  const due = new Map(invs.map((i) => [i.id, i.dueDate!]));
  const samples = paid.filter((p) => due.has(p.invoiceId!)).map((p) => ({ dueDate: due.get(p.invoiceId!)!, paidAt: p.bookedAt }));
  const outflows = pos.map((po) => {
    const remaining = po.items.reduce((s, i) => s + Math.max(0, i.quantity - i.receivedQty) * i.unitCents, 0);
    const base = (po.orderedAt ?? po.createdAt).getTime();
    return { cents: remaining, dueDate: new Date(base + (po.supplier.leadTimeDays + PO_PAYMENT_TERMS_DAYS) * 86400000) };
  });
  const f = buildCashflow({ now, inflows: open.map((o) => ({ openCents: o.openCents, dueDate: o.dueDate })), outflows, delayDays: averageDelayDays(samples), weeks });
  return { ...f, poPaymentDays: PO_PAYMENT_TERMS_DAYS };
}

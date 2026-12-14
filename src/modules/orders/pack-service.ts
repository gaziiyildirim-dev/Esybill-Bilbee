import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";

/** Sipariş paketlendi: yalnızca henüz gönderilmemiş siparişler. */
export async function markPacked(a: { tenantId: string; actorId: string; orderId: string }) {
  const o = await prismaBase.order.findFirst({ where: { id: a.orderId, tenantId: a.tenantId } });
  if (!o) throw new AppError("not_found");
  if (o.status === "SHIPPED" || o.status === "DELIVERED") throw new AppError("order_shipped");
  await prismaBase.$transaction(async (tx) => {
    await tx.order.updateMany({ where: { id: o.id, tenantId: a.tenantId }, data: { status: "PACKED" } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "order.packed", entity: "Order", entityId: o.id, payload: {} });
  });
  return { orderNumber: o.orderNumber };
}

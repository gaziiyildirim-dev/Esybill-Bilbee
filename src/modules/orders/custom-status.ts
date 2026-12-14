import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";

export const COLORS = ["gray", "blue", "green", "amber", "red"] as const;
export const MAX_STATUSES = 20;
type Who = { tenantId: string; actorId: string; actor: ActorLike };

export async function saveCustomStatus(a: Who & { name: string; color: string }) {
  assertCan(a.actor, "team:manage");
  const name = a.name.trim();
  if (name.length < 2 || name.length > 40) throw new AppError("cs_name");
  if (!(COLORS as readonly string[]).includes(a.color)) throw new AppError("cs_color");
  return prismaBase.$transaction(async (tx) => {
    const ex = await tx.customStatus.findFirst({ where: { tenantId: a.tenantId, name } });
    if (!ex && (await tx.customStatus.findMany({ where: { tenantId: a.tenantId }, select: { id: true }, take: MAX_STATUSES + 1 })).length >= MAX_STATUSES) throw new AppError("cs_limit");
    if (ex) await tx.customStatus.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { color: a.color } });
    const row = ex ?? (await tx.customStatus.create({ data: { tenantId: a.tenantId, name, color: a.color } }));
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "customstatus.save", entity: "CustomStatus", entityId: row.id, payload: { name, color: a.color } });
    return row.id;
  });
}

export async function deleteCustomStatus(a: Who & { id: string }) {
  assertCan(a.actor, "team:manage");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.customStatus.deleteMany({ where: { id: a.id, tenantId: a.tenantId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "customstatus.delete", entity: "CustomStatus", entityId: a.id, payload: {} });
  });
}

/** Siparişe özel durum ata/kaldır (null). Sistem durumunu (NEW/SHIPPED…) ETKİLEMEZ. */
export async function setOrderCustomStatus(a: Who & { orderId: string; statusId: string | null }) {
  assertCan(a.actor, "orders:write");
  await prismaBase.$transaction(async (tx) => {
    if (a.statusId && !(await tx.customStatus.findFirst({ where: { id: a.statusId, tenantId: a.tenantId } }))) throw new AppError("not_found");
    const r = await tx.order.updateMany({ where: { id: a.orderId, tenantId: a.tenantId }, data: { customStatusId: a.statusId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "order.customstatus", entity: "Order", entityId: a.orderId, payload: { statusId: a.statusId } });
  });
}

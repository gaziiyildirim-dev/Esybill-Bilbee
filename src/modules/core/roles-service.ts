import { prismaBase } from "./tenant-db";
import { appendAudit } from "./audit-service";
import { AppError } from "./errors";
import { actorOf, assertCan, can, DELEGABLE, isPermission, NON_DELEGABLE, type ActorLike, type Permission } from "./rbac";

const isOwner = (a: ActorLike) => (typeof a === "string" ? a : a.role) === "OWNER";

/** Özel rol oluştur/güncelle. Yetkiler yalnızca devredilebilir kümeden olabilir (team:manage ve billing:manage asla). Değişiklik üyelere anında yansır (yetki her istekte okunur). */
export async function saveCustomRole(a: { tenantId: string; actorId: string; actor: ActorLike; id?: string; name: string; permissions: string[] }) {
  assertCan(a.actor, "team:manage");
  const name = a.name.trim();
  if (name.length < 2 || name.length > 40) throw new AppError("role_name");
  const perms = [...new Set(a.permissions)];
  if (!perms.length || perms.some((p) => !isPermission(p) || NON_DELEGABLE.includes(p as Permission))) throw new AppError("role_perms");
  // Ayrıcalık yükseltme koruması: kullanıcı kendinde olmayan yetkiyi bir role veremez
  if (perms.some((p) => !can(a.actor, p as Permission))) throw new AppError("no_access");
  return prismaBase.$transaction(async (tx) => {
    const clash = await tx.customRole.findFirst({ where: { tenantId: a.tenantId, name } });
    if (clash && clash.id !== a.id) throw new AppError("role_exists");
    let id = a.id;
    if (id) {
      const r = await tx.customRole.updateMany({ where: { id, tenantId: a.tenantId }, data: { name, permissions: perms } });
      if (!r.count) throw new AppError("not_found");
    } else {
      id = (await tx.customRole.create({ data: { tenantId: a.tenantId, name, permissions: perms } })).id;
    }
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: a.id ? "role.update" : "role.create", entity: "CustomRole", entityId: id, payload: { name, permissions: perms.sort() } });
    return { id };
  });
}

export async function deleteCustomRole(a: { tenantId: string; actorId: string; actor: ActorLike; id: string }) {
  assertCan(a.actor, "team:manage");
  await prismaBase.$transaction(async (tx) => {
    const role = await tx.customRole.findFirst({ where: { id: a.id, tenantId: a.tenantId } });
    if (!role) throw new AppError("not_found");
    if (await tx.membership.findFirst({ where: { tenantId: a.tenantId, customRoleId: a.id } })) throw new AppError("role_in_use");
    await tx.customRole.deleteMany({ where: { id: a.id, tenantId: a.tenantId } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "role.delete", entity: "CustomRole", entityId: a.id, payload: { name: role.name } });
  });
}

export type NewRole = { system: "ADMIN" | "MEMBER" | "ACCOUNTANT_READONLY" } | { customRoleId: string };

/** Üyenin rolünü değiştir. OWNER'a ve kendine dokunulamaz; ADMIN vermek/almak yalnızca OWNER'a ait. Dört-göz açıksa onaylayabilecek ≥2 üye kalmalı. */
export async function setMemberRole(a: { tenantId: string; actorId: string; actor: ActorLike; userId: string; to: NewRole }) {
  assertCan(a.actor, "team:manage");
  if (a.userId === a.actorId) throw new AppError("role_self");
  await prismaBase.$transaction(async (tx) => {
    const m = await tx.membership.findFirst({ where: { tenantId: a.tenantId, userId: a.userId } });
    if (!m) throw new AppError("not_found");
    if (m.role === "OWNER") throw new AppError("role_owner");
    const newIsAdmin = "system" in a.to && a.to.system === "ADMIN";
    if ((m.role === "ADMIN" || newIsAdmin) && !isOwner(a.actor)) throw new AppError("role_admin_owner_only");
    let data: { role: "ADMIN" | "MEMBER" | "ACCOUNTANT_READONLY" | "CUSTOM"; customRoleId: string | null };
    if ("system" in a.to) {
      if (!["ADMIN", "MEMBER", "ACCOUNTANT_READONLY"].includes(a.to.system)) throw new AppError("role_invalid");
      data = { role: a.to.system, customRoleId: null };
    } else {
      const cr = await tx.customRole.findFirst({ where: { id: a.to.customRoleId, tenantId: a.tenantId } });
      if (!cr) throw new AppError("not_found");
      data = { role: "CUSTOM", customRoleId: cr.id };
    }
    await tx.membership.updateMany({ where: { id: m.id, tenantId: a.tenantId }, data });
    const t = await tx.tenant.findFirst({ where: { id: a.tenantId }, select: { fourEyesCents: true } });
    if (t?.fourEyesCents != null) {
      const ms = await tx.membership.findMany({ where: { tenantId: a.tenantId }, include: { customRole: { select: { permissions: true } } }, take: 500 });
      if (ms.filter((x) => can(actorOf(x), "invoices:issue")).length < 2) throw new AppError("four_eyes_need_two"); // atomik: yetersizse tüm değişiklik geri alınır
    }
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "member.role", entity: "Membership", entityId: m.id, payload: { userId: a.userId, from: m.role, to: data.role, customRoleId: data.customRoleId } });
  });
}

export const DELEGABLE_PERMISSIONS = DELEGABLE;

/** Üyenin depo kapsamı. Boş liste = tüm depolar. OWNER'a uygulanamaz (kendini zaten yetkilendirebilir); ADMIN'e yalnızca OWNER. */
export async function setMemberWarehouses(a: { tenantId: string; actorId: string; actor: ActorLike; userId: string; warehouseIds: string[] }) {
  assertCan(a.actor, "team:manage");
  const ids = [...new Set(a.warehouseIds)];
  await prismaBase.$transaction(async (tx) => {
    const m = await tx.membership.findFirst({ where: { tenantId: a.tenantId, userId: a.userId } });
    if (!m) throw new AppError("not_found");
    if (m.role === "OWNER") throw new AppError("role_owner");
    if (m.role === "ADMIN" && !isOwner(a.actor)) throw new AppError("role_admin_owner_only");
    if (ids.length) {
      const found = await tx.warehouse.findMany({ where: { tenantId: a.tenantId }, select: { id: true }, take: 500 });
      const ok = new Set(found.map((w) => w.id));
      if (ids.some((i) => !ok.has(i))) throw new AppError("not_found");
    }
    await tx.membership.updateMany({ where: { id: m.id, tenantId: a.tenantId }, data: { warehouseIds: ids } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "member.warehouses", entity: "Membership", entityId: m.id, payload: { userId: a.userId, warehouseIds: ids } });
  });
}

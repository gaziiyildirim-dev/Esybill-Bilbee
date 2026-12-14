import { AppError } from "./errors";
import { prismaBase } from "./tenant-db";
import { scopeOf, type WhScope } from "./scope";
import { actorOf, assertCan, type Actor, type Permission, type Role } from "./rbac";

export interface RequestContext {
  userId: string;
  tenantId: string;
  role: Role;
  perms?: Actor["perms"];
  whScope: WhScope;
}

/**
 * Kimlik sağlayıcıdan gelen authId + seçili tenantId → doğrulanmış bağlam.
 * Üyelik yoksa hata. Her API rotası ve server action bunu çağırmalı.
 * TODO(sor): kimlik sağlayıcı seçimi (Auth.js / Supabase Auth / Clerk-EU); authId'yi oradan al.
 */
export async function requireContext(authId: string, tenantId: string, perm: Permission): Promise<RequestContext> {
  const m = await prismaBase.membership.findFirst({
    where: { tenantId, user: { authId } },
    select: { userId: true, role: true, customRole: { select: { permissions: true } }, warehouseIds: true },
  });
  if (!m) throw new AppError("no_access");
  assertCan(actorOf(m), perm);
  return { userId: m.userId, tenantId, role: m.role as Role, perms: actorOf(m).perms, whScope: scopeOf(m.warehouseIds) };
}

export type Role = "OWNER" | "ADMIN" | "MEMBER" | "ACCOUNTANT_READONLY" | "CUSTOM";

export type Permission =
  | "orders:read" | "orders:write"
  | "stock:read" | "stock:write"
  | "shipping:write"
  | "invoices:read" | "invoices:issue" | "invoices:storno"
  | "accounting:read" | "accounting:export"
  | "inbound:read" | "inbound:approve"
  | "rules:read" | "rules:write"
  | "channels:manage"
  | "team:manage"
  | "billing:manage";

const READ: Permission[] = [
  "orders:read", "stock:read", "invoices:read", "accounting:read", "inbound:read", "rules:read",
];

const MEMBER: Permission[] = [
  ...READ, "orders:write", "stock:write", "shipping:write", "invoices:issue", "inbound:approve", "rules:write",
];

const ADMIN: Permission[] = [
  ...MEMBER, "invoices:storno", "accounting:export", "channels:manage", "team:manage",
];

/** Steuerberater: salt-okunur + DATEV export. Yazma yok. */
const ACCOUNTANT: Permission[] = [...READ, "accounting:export"];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  OWNER: new Set<Permission>([...ADMIN, "billing:manage"]),
  ADMIN: new Set(ADMIN),
  MEMBER: new Set(MEMBER),
  ACCOUNTANT_READONLY: new Set(ACCOUNTANT),
  CUSTOM: new Set(), // fail-closed: özel rolün yetkileri Actor.perms ile gelir; gelmezse hiçbir şey yapılamaz
};

/** Yetki sahibi: rol + (özel rol için) etkin yetki kümesi. Düz Role string'i de kabul edilir. */
export interface Actor { role: Role; perms?: ReadonlySet<Permission> }
export type ActorLike = Role | Actor;

export const ALL_PERMISSIONS: readonly Permission[] = [...new Set<Permission>([...ADMIN, "billing:manage"])];
/** Özel role verilemeyen yetkiler: yetki yönetimi ve faturalama yükseltme riski taşır (yalnızca OWNER/ADMIN). */
export const NON_DELEGABLE: readonly Permission[] = ["team:manage", "billing:manage"];
export const DELEGABLE: readonly Permission[] = ALL_PERMISSIONS.filter((p) => !NON_DELEGABLE.includes(p));
export const isPermission = (v: unknown): v is Permission => typeof v === "string" && (ALL_PERMISSIONS as readonly string[]).includes(v);

/** Üyelik kaydından etkin yetki sahibi. CUSTOM ama rol kaydı yok/bozuk → boş küme (fail-closed). Bilinmeyen/devredilemez yetkiler elenir. */
export function actorOf(m: { role: string; customRole?: { permissions: string[] } | null }): Actor {
  const role = m.role as Role;
  if (role !== "CUSTOM") return { role };
  return { role, perms: new Set((m.customRole?.permissions ?? []).filter((p): p is Permission => isPermission(p) && !NON_DELEGABLE.includes(p))) };
}

export const can = (who: ActorLike, perm: Permission) => {
  if (typeof who === "string") return ROLE_PERMISSIONS[who]?.has(perm) ?? false;
  if (who.perms) return who.perms.has(perm);
  return ROLE_PERMISSIONS[who.role]?.has(perm) ?? false;
};

export class ForbiddenError extends Error {
  constructor(perm: Permission) {
    super(`Yetki yok: ${perm}`);
    this.name = "ForbiddenError";
  }
}

export function assertCan(who: ActorLike, perm: Permission): void {
  if (!can(who, perm)) throw new ForbiddenError(perm);
}

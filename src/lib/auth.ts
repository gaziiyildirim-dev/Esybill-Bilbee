import { hasPasskey } from "@/modules/auth/passkey-service";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prismaBase } from "@/modules/core/tenant-db";
import { scopeOf, type WhScope } from "@/modules/core/scope";
import { actorOf, can, type Actor, type Permission, type Role } from "@/modules/core/rbac";
import { resolveSession } from "@/modules/auth/auth-service";

export interface Ctx { authId: string; userId: string; tenantId: string; role: Role; perms?: Actor["perms"]; whScope: WhScope; sessionHash?: string }

export const SESSION_COOKIE = "sid";
/** Geliştirme girişi (/dev-login) yalnızca geliştirmede veya ALLOW_DEV_AUTH=1 ile; üretimde varsayılan KAPALI. */
export const devAuthAllowed = () => process.env.NODE_ENV !== "production" || process.env.ALLOW_DEV_AUTH === "1";

/**
 * Kimlik: önce sunucu tarafı oturum (parola + isteğe bağlı TOTP). MFA tamamlanmamış oturum kullanılamaz.
 * Firma MFA'yı zorunlu kılıyorsa ve kullanıcıda kapalıysa yalnızca /account erişilebilir (allowMfaGap ile).
 */
export async function getContext(opts: { allowMfaGap?: boolean } = {}): Promise<Ctx> {
  const c = await cookies();
  const raw = c.get(SESSION_COOKIE)?.value;
  const s = await resolveSession(raw);
  if (s) {
    if (!s.mfaOk) redirect("/login/mfa");
    const incl = { user: true, customRole: { select: { permissions: true } }, tenant: { select: { requireMfa: true } } } as const;
    const wanted = s.ssoTenantId ?? s.tenantId; // SSO oturumu yalnızca kendi firmasına bağlıdır
    const m =
      (wanted ? await prismaBase.membership.findFirst({ where: { userId: s.userId, tenantId: wanted }, include: incl }) : null) ??
      (s.ssoTenantId ? null : await prismaBase.membership.findFirst({ where: { userId: s.userId }, orderBy: { id: "asc" }, include: incl }));
    if (!m) redirect("/login");
    if (m.tenant.requireMfa && !m.user.totpEnabled && !opts.allowMfaGap && s.ssoTenantId !== m.tenantId && !(await hasPasskey(m.userId))) redirect("/account?need=mfa");
    return { authId: m.user.authId ?? "", userId: m.userId, tenantId: m.tenantId, role: m.role as Role, perms: actorOf(m).perms, whScope: scopeOf(m.warehouseIds), sessionHash: s.tokenHash };
  }
  if (!devAuthAllowed()) redirect("/login");
  const authId = c.get("dev_auth")?.value;
  const tenantId = c.get("dev_tenant")?.value;
  if (!authId || !tenantId) redirect("/login");
  const m = await prismaBase.membership.findFirst({ where: { tenantId, user: { authId } }, select: { userId: true, role: true, customRole: { select: { permissions: true } }, warehouseIds: true } });
  if (!m) redirect("/login");
  return { authId, userId: m.userId, tenantId, role: m.role as Role, perms: actorOf(m).perms, whScope: scopeOf(m.warehouseIds) };
}

/** Sayfa/aksiyon girişinde: yetki yoksa ana sayfaya mesajla yönlendirir. */
export async function requirePerm(perm: Permission): Promise<Ctx> {
  const ctx = await getContext();
  if (!can(ctx, perm)) redirect("/?msg=" + encodeURIComponent("Keine Berechtigung für diese Aktion."));
  return ctx;
}

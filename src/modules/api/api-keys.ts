import { createHash, randomBytes } from "node:crypto";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, can, DELEGABLE, type ActorLike, type Permission } from "../core/rbac";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const KEY_PREFIX = "erp_live_";
/** API anahtarına verilebilecek kapsamlar: devredilebilir yetkilerden, yalnızca bu API'nin kullandıkları. */
/** MCP anahtarları ek olarak "orders:write" (etiket önerisi) alabilir; fatura/kanal/ekip yetkileri ASLA. */
export const MCP_SCOPES: readonly Permission[] = [...DELEGABLE.filter((p) => ["orders:read", "stock:read", "stock:write", "invoices:read", "orders:write"].includes(p))];
export const API_SCOPES: readonly Permission[] = DELEGABLE.filter((p) => ["orders:read", "stock:read", "stock:write", "invoices:read"].includes(p));
const TOUCH_MS = 10 * 60_000; // lastUsedAt yazımı en fazla 10 dakikada bir (yazma yükü)

/** Anahtar oluşturur. Düz anahtar YALNIZCA burada döner. Kapsamlar kullanıcının kendi yetkisini aşamaz. */
export async function createApiKey(a: { tenantId: string; actorId: string; actor: ActorLike; name: string; scopes: string[]; mcp?: boolean; expiresAt?: Date | null; now?: Date }) {
  assertCan(a.actor, "team:manage");
  const name = a.name.trim();
  if (name.length < 2 || name.length > 60) throw new AppError("key_name");
  const scopes = [...new Set(a.scopes)];
  if (!scopes.length || scopes.some((s) => !((a.mcp ? MCP_SCOPES : API_SCOPES) as readonly string[]).includes(s))) throw new AppError("key_scopes");
  if (scopes.some((s) => !can(a.actor, s as Permission))) throw new AppError("no_access");
  const now = a.now ?? new Date();
  if (a.expiresAt && a.expiresAt.getTime() <= now.getTime()) throw new AppError("key_expiry");
  const secret = KEY_PREFIX + randomBytes(24).toString("base64url");
  const row = await prismaBase.$transaction(async (tx) => {
    const k = await tx.apiKey.create({ data: { tenantId: a.tenantId, name, prefix: secret.slice(0, KEY_PREFIX.length + 4), keyHash: sha(secret), scopes, createdById: a.actorId, mcp: !!a.mcp, expiresAt: a.expiresAt ?? null } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "apikey.create", entity: "ApiKey", entityId: k.id, payload: { name, mcp: !!a.mcp, scopes: scopes.sort(), expiresAt: a.expiresAt?.toISOString() ?? null } });
    return k;
  });
  return { id: row.id, key: secret };
}

export async function revokeApiKey(a: { tenantId: string; actorId: string; actor: ActorLike; id: string; now?: Date }) {
  assertCan(a.actor, "team:manage");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.apiKey.updateMany({ where: { id: a.id, tenantId: a.tenantId, revokedAt: null }, data: { revokedAt: a.now ?? new Date() } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "apikey.revoke", entity: "ApiKey", entityId: a.id, payload: {} });
  });
}

export interface ApiPrincipal { tenantId: string; keyId: string; perms: ReadonlySet<Permission>; mcp: boolean; createdById: string }

/** "Authorization: Bearer erp_live_…" → yetki sahibi; geçersiz/iptal/süresi dolmuş → null (ayrım yapılmaz: bilgi sızdırmaz). */
export async function authenticateApiKey(header: string | null, now = new Date()): Promise<ApiPrincipal | null> {
  const m = /^Bearer\s+(\S{20,200})$/i.exec(header ?? "");
  if (!m || !m[1]!.startsWith(KEY_PREFIX)) return null;
  const k = await prismaBase.apiKey.findFirst({ where: { keyHash: sha(m[1]!) } });
  if (!k || k.revokedAt || (k.expiresAt && k.expiresAt.getTime() <= now.getTime())) return null;
  if (!k.lastUsedAt || now.getTime() - k.lastUsedAt.getTime() > TOUCH_MS) await prismaBase.apiKey.updateMany({ where: { id: k.id, tenantId: k.tenantId }, data: { lastUsedAt: now } });
  return { tenantId: k.tenantId, keyId: k.id, mcp: k.mcp, createdById: k.createdById, perms: new Set(k.scopes.filter((s): s is Permission => ((k.mcp ? MCP_SCOPES : API_SCOPES) as readonly string[]).includes(s))) };
}

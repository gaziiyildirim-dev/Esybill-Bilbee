import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { actorOf, can, type Permission, type Role } from "../core/rbac";
import { toolByName } from "./tools";
import type { PreviewLine } from "./types";
import type { AgentCtx, AgentTool } from "./types";

/** İkinci onay süresi: tek tıklık işlemden (10 dk) uzun; başka bir kişinin ulaşabilmesi için. */
export const SECOND_APPROVAL_TTL_MS = 24 * 3600_000;

/**
 * Dört göz kuralı: firma eşiği (Tenant.fourEyesCents) tanımlıysa ve aracın tutarı eşiğe EŞİT/ÜSTÜ ise iki farklı yetkili onaylar.
 * Tutarı hesaplanamıyorsa (amount tanımsız) kural uygulanmaz; tutar hesaplanırken hata olursa güvenli taraf: ikinci onay İSTENİR.
 */
export async function fourEyesFor(ctx: Pick<AgentCtx, "tenantId"> & AgentCtx, tool: AgentTool<never>, input: unknown): Promise<{ amountCents: number | null; needsSecond: boolean }> {
  if (!tool.amount) return { amountCents: null, needsSecond: false };
  const t = await prismaBase.tenant.findFirst({ where: { id: ctx.tenantId }, select: { fourEyesCents: true } });
  const threshold = t?.fourEyesCents ?? null;
  if (threshold == null) {
    try { return { amountCents: await tool.amount(ctx, input as never), needsSecond: false }; } catch { return { amountCents: null, needsSecond: false }; }
  }
  try {
    const amountCents = await tool.amount(ctx, input as never);
    return { amountCents, needsSecond: amountCents >= threshold };
  } catch {
    return { amountCents: null, needsSecond: true };
  }
}

/** Eşik ayarı (null = kapalı). İkinci onaylayıcı olabilecek ≥2 üye yoksa reddedilir (tüm işlemler kilitlenmesin). */
export async function setFourEyes(a: { tenantId: string; actorId: string; cents: number | null }) {
  if (a.cents != null && (!Number.isInteger(a.cents) || a.cents < 100 || a.cents > 1_000_000_000)) throw new AppError("four_eyes_amount");
  if (a.cents != null) {
    const ms = await prismaBase.membership.findMany({ where: { tenantId: a.tenantId }, select: { role: true, customRole: { select: { permissions: true } } }, take: 500 });
    if (ms.filter((m) => can(actorOf(m), "invoices:issue")).length < 2) throw new AppError("four_eyes_need_two");
  }
  await prismaBase.tenant.updateMany({ where: { id: a.tenantId }, data: { fourEyesCents: a.cents } });
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "tenant.fourEyes", entity: "Tenant", entityId: a.tenantId, payload: { cents: a.cents } }); });
}

export interface SecondApprovalItem { id: string; tool: string; preview: PreviewLine[]; amountCents: number | null; requestedBy: string; firstApprover: string | null; expiresAt: Date; canAct: boolean; mine: boolean }

/** Ekran/özet için: bu kullanıcının görebileceği (aracın yetkisine sahip olduğu) ikinci onay bekleyen işlemler. Süresi dolanlar EXPIRED yapılır. */
export async function listSecondApprovals(a: { tenantId: string; userId: string; role: Role; perms?: ReadonlySet<Permission>; now?: Date }): Promise<SecondApprovalItem[]> {
  const now = a.now ?? new Date();
  await prismaBase.agentAction.updateMany({ where: { tenantId: a.tenantId, needsSecond: true, status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED" } });
  const rows = await prismaBase.agentAction.findMany({ where: { tenantId: a.tenantId, needsSecond: true, status: "PENDING" }, orderBy: { createdAt: "asc" }, take: 100 });
  const ids = [...new Set(rows.flatMap((r) => [r.userId, r.firstApproverId].filter((x): x is string => !!x)))];
  const users = ids.length ? await prismaBase.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  const nm = new Map(users.map((u) => [u.id, u.name || u.email]));
  const out: SecondApprovalItem[] = [];
  for (const r of rows) {
    const t = toolByName(r.tool);
    if (!t || t.kind !== "write" || !can(a, t.perm)) continue;
    out.push({ id: r.id, tool: r.tool, preview: r.preview as unknown as PreviewLine[], amountCents: r.amountCents, requestedBy: nm.get(r.userId) ?? "?", firstApprover: r.firstApproverId ? nm.get(r.firstApproverId) ?? "?" : null, expiresAt: r.expiresAt, canAct: r.firstApproverId !== a.userId, mine: r.userId === a.userId });
  }
  return out;
}

import { z } from "zod";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { actorOf, can, type Permission, type Role } from "../core/rbac";
import { scopeOf } from "../core/scope";
import { Condition } from "../ai-rules/rule-schema";
import { matches, type OrderContext } from "../ai-rules/evaluate";
import { toolByName } from "./tools";
import { fourEyesFor, SECOND_APPROVAL_TTL_MS } from "./four-eyes";
import type { AgentCtx, AgentDeps } from "./types";

/**
 * AUTOPILOT = önceden onaylı kalıcı izin. Güvenlik tasarımı ("güven merdiveni"):
 *  1) Her politika GÖLGE modda doğar: ajan yalnızca öneri üretir, kullanıcı onaylar (her onay sayılır).
 *  2) AUTO'ya yalnızca bir YÖNETİCİ, ekranda butonla terfi ettirir (sesle/ajanla ASLA) ve yeterli onay geçmişi gerekir (normal 3, geri alınamaz işlemler 10).
 *  3) AUTO sınırları: günlük üst sınır, bitiş tarihi (varsayılan 90 gün), oluşturanın GÜNCEL yetkisi, 3 hatada otomatik duraklatma, tek tuşla tümünü durdur.
 *  4) Her otomatik işlem AgentAction (via=autopilot) + denetim kaydı bırakır; aynı varlık için bir politika en fazla bir kez çalışır.
 */
export const PolicyCondition = z.union([Condition, z.object({ field: z.literal("paid"), value: z.boolean() })]);
export type PolicyCondition = z.infer<typeof PolicyCondition>;

export const ELIGIBLE: Record<string, { scope: "order" | "day" }> = {
  add_order_tag: { scope: "order" }, create_document: { scope: "order" }, issue_invoice: { scope: "order" }, mark_packed: { scope: "order" }, run_dunning: { scope: "day" },
};
export const REQUIRED_APPROVALS = { normal: 3, high: 10 } as const;
export const MAX_PER_DAY_CAP = { normal: 200, high: 100 } as const;
export const MAX_POLICIES = 30, DEFAULT_DAYS = 90, MAX_DAYS = 365, SHADOW_TTL_MS = 48 * 3600_000, LOOKBACK_DAYS = 14, MAX_CANDIDATES = 200, MAX_FAILS = 3;

export interface OrderFacts extends OrderContext { paid: boolean }
export const conditionMatches = (c: PolicyCondition, f: OrderFacts) => (c.field === "paid" ? c.value === f.paid : matches(c, f));
export const policyMatches = (conds: PolicyCondition[], f: OrderFacts) => conds.every((c) => conditionMatches(c, f));
const riskOf = (tool: string) => (toolByName(tool)?.risk === "high" ? "high" : "normal") as "normal" | "high";
const utcDayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

type Actor = { tenantId: string; userId: string; role: Role; perms?: ReadonlySet<Permission> };

export async function createPolicy(a: Actor & { name: string; tool: string; args?: Record<string, unknown>; conditions?: unknown; maxPerDay?: number; days?: number }) {
  const meta = ELIGIBLE[a.tool], tool = toolByName(a.tool);
  if (!meta || !tool) throw new AppError("policy_tool");
  if (!can(a, tool.perm)) throw new AppError("no_access");
  const name = a.name.trim();
  if (!name || name.length > 80) throw new AppError("policy_name");
  const conds = z.array(PolicyCondition).max(10).safeParse(a.conditions ?? []);
  if (!conds.success) throw new AppError("policy_conditions");
  let args: Record<string, unknown> = {};
  if (meta.scope === "order") {
    const p = tool.schema.safeParse({ ...(a.args ?? {}), orderNumber: "x" });
    if (!p.success) throw new AppError("policy_args");
    args = { ...(p.data as Record<string, unknown>) }; delete args.orderNumber;
  }
  const risk = riskOf(a.tool);
  const maxPerDay = Math.min(Math.max(Math.trunc(a.maxPerDay ?? 20), 1), MAX_PER_DAY_CAP[risk]);
  const days = Math.min(Math.max(Math.trunc(a.days ?? DEFAULT_DAYS), 1), MAX_DAYS);
  if ((await prismaBase.agentPolicy.count({ where: { tenantId: a.tenantId } })) >= MAX_POLICIES) throw new AppError("policy_limit", { max: MAX_POLICIES });
  return prismaBase.$transaction(async (tx) => {
    const p = await tx.agentPolicy.create({ data: { tenantId: a.tenantId, createdById: a.userId, name, tool: a.tool, args: args as object, conditions: conds.data as object[], mode: "SHADOW", maxPerDay, expiresAt: new Date(Date.now() + days * 86400000) } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.userId, action: "agent.policy.create", entity: "AgentPolicy", entityId: p.id, payload: { name, tool: a.tool, args, conditions: conds.data, maxPerDay, days } as never });
    return p;
  });
}

async function load(a: Actor, id: string) {
  const p = await prismaBase.agentPolicy.findFirst({ where: { id, tenantId: a.tenantId } });
  if (!p) throw new AppError("not_found");
  return p;
}
const setMode = async (a: Actor, id: string, data: { mode: "SHADOW" | "AUTO" | "PAUSED"; pausedReason?: string | null }, action: string) => {
  await prismaBase.$transaction(async (tx) => {
    await tx.agentPolicy.updateMany({ where: { id, tenantId: a.tenantId }, data: { pausedReason: null, ...data } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.userId, action, entity: "AgentPolicy", entityId: id, payload: data });
  });
};

/** AUTO'ya terfi: yalnızca yönetici (team:manage), yeterli gölge onayı ve geçerli süre ile. */
export async function promotePolicy(a: Actor & { id: string }) {
  if (!can(a, "team:manage")) throw new AppError("no_access");
  const p = await load(a, a.id);
  const need = REQUIRED_APPROVALS[riskOf(p.tool)];
  if (p.approvals < need) throw new AppError("policy_need_approvals", { need, have: p.approvals });
  if (p.expiresAt <= new Date()) throw new AppError("policy_expired");
  await setMode(a, p.id, { mode: "AUTO" }, "agent.policy.promote");
}
export async function pausePolicy(a: Actor & { id: string }) {
  const p = await load(a, a.id);
  if (!can(a, toolByName(p.tool)?.perm ?? "team:manage")) throw new AppError("no_access");
  await setMode(a, p.id, { mode: "PAUSED", pausedReason: "manual" }, "agent.policy.pause");
}
/** Devam: her zaman GÖLGE'ye döner; tekrar AUTO için yönetici terfisi gerekir. */
export async function resumePolicy(a: Actor & { id: string }) {
  const p = await load(a, a.id);
  if (!can(a, toolByName(p.tool)?.perm ?? "team:manage")) throw new AppError("no_access");
  if (p.expiresAt <= new Date()) throw new AppError("policy_expired");
  await setMode(a, p.id, { mode: "SHADOW" }, "agent.policy.resume");
}
export async function deletePolicy(a: Actor & { id: string }) {
  const p = await load(a, a.id);
  if (!can(a, toolByName(p.tool)?.perm ?? "team:manage")) throw new AppError("no_access");
  await prismaBase.$transaction(async (tx) => {
    await tx.agentPolicy.deleteMany({ where: { id: p.id, tenantId: a.tenantId } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.userId, action: "agent.policy.delete", entity: "AgentPolicy", entityId: p.id, payload: { name: p.name } });
  });
}
/** Acil durdurma: tüm aktif politikalar duraklar. Herkes (yetkisi olan) yapabilir; sonuç yalnızca güvenliği artırır. */
export async function pauseAllPolicies(a: Actor) {
  if (!can(a, "invoices:issue")) throw new AppError("no_access");
  const r = await prismaBase.agentPolicy.updateMany({ where: { tenantId: a.tenantId, mode: { in: ["AUTO", "SHADOW"] } }, data: { mode: "PAUSED", pausedReason: "pause_all" } });
  await prismaBase.$transaction((tx) => appendAudit(tx, { tenantId: a.tenantId, actorId: a.userId, action: "agent.policy.pause_all", entity: "AgentPolicy", entityId: "all", payload: { count: r.count } }));
  return r.count;
}

export interface SweepResult { proposed: number; executed: number; failed: number; skipped: number; paused: number }

/** Süpürme (worker, 10 dk): tüm politikalar için uygun varlıkları bulur; GÖLGE → öneri, AUTO → çalıştırır. İdempotent (policyId+entityKey benzersiz). */
export async function sweepPolicies(a: { deps: AgentDeps; now?: Date; tenantId?: string }): Promise<SweepResult> {
  const now = a.now ?? new Date();
  const out: SweepResult = { proposed: 0, executed: 0, failed: 0, skipped: 0, paused: 0 };
  const pause = async (p: { id: string; tenantId: string }, reason: string) => {
    await prismaBase.agentPolicy.updateMany({ where: { id: p.id, tenantId: p.tenantId }, data: { mode: "PAUSED", pausedReason: reason } });
    out.paused++;
  };
  const policies = await prismaBase.agentPolicy.findMany({ where: { mode: { in: ["SHADOW", "AUTO"] }, ...(a.tenantId ? { tenantId: a.tenantId } : {}) } });
  for (const p of policies) {
    const tool = toolByName(p.tool), meta = ELIGIBLE[p.tool];
    if (!tool || !meta) { await pause(p, "tool_removed"); continue; }
    if (p.expiresAt <= now) { await pause(p, "expired"); continue; }
    const m = await prismaBase.membership.findFirst({ where: { tenantId: p.tenantId, userId: p.createdById }, include: { customRole: { select: { permissions: true } } } });
    const act = m ? actorOf(m) : null;
    if (!m || !act || !can(act, tool.perm)) { await pause(p, "no_access"); continue; }
    const ctx: AgentCtx = { tenantId: p.tenantId, userId: p.createdById, role: act.role, perms: act.perms, whScope: scopeOf(m.warehouseIds), deps: a.deps };
    const risk = riskOf(p.tool);
    const auto = p.mode === "AUTO";

    let remaining: number;
    if (auto) remaining = p.maxPerDay - (await prismaBase.agentPolicyRun.count({ where: { policyId: p.id, status: "EXECUTED", createdAt: { gte: utcDayStart(now) } } }));
    else remaining = Math.min(p.maxPerDay, 20) - (await prismaBase.agentAction.count({ where: { policyId: p.id, status: "PENDING" } }));
    if (remaining <= 0) continue;

    type Cand = { key: string; input: Record<string, unknown> };
    let cands: Cand[] = [];
    if (meta.scope === "day") {
      cands = [{ key: `day:${now.toISOString().slice(0, 10)}`, input: { ...(p.args as object) } }];
    } else {
      const conds = z.array(PolicyCondition).safeParse(p.conditions);
      if (!conds.success) { await pause(p, "bad_conditions"); continue; }
      const orders = await prismaBase.order.findMany({
        where: {
          tenantId: p.tenantId, placedAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * 86400000) },
          status: p.tool === "mark_packed" ? { in: ["NEW", "CONFIRMED"] } : { notIn: ["CANCELLED", "RETURNED"] },
          ...(p.tool === "issue_invoice" ? { invoices: { none: { kind: "INVOICE" } } } : {}),
        },
        include: { items: true, channel: true }, orderBy: { placedAt: "asc" }, take: MAX_CANDIDATES,
      });
      const done = new Set((await prismaBase.agentPolicyRun.findMany({ where: { policyId: p.id, entityKey: { in: orders.map((o) => `order:${o.id}`) } }, select: { entityKey: true } })).map((r) => r.entityKey));
      for (const o of orders) {
        if (done.has(`order:${o.id}`)) continue;
        const facts: OrderFacts = { shippingCountry: (o.shippingAddress as { country?: string }).country ?? "", totalCents: o.totalCents, channel: o.channel?.type ?? "MANUAL", skus: o.items.map((i) => i.sku), paid: o.paymentStatus === "PAID" };
        if (policyMatches(conds.data, facts)) cands.push({ key: `order:${o.id}`, input: { ...(p.args as object), orderNumber: o.orderNumber } });
      }
    }

    let fails = 0;
    for (const c of cands) {
      if (remaining <= 0) break;
      const run = await prismaBase.agentPolicyRun.create({ data: { tenantId: p.tenantId, policyId: p.id, entityKey: c.key, status: "CLAIMED" } }).catch(() => null);
      if (!run) continue; // başka süpürme aldı
      const finish = (status: string, extra: { error?: string; actionId?: string } = {}) => prismaBase.agentPolicyRun.updateMany({ where: { id: run.id }, data: { status, ...extra } });
      try {
        const input = tool.schema.parse(c.input);
        const preview = await tool.preview!(ctx, input);
        // Dört göz eşiği: AUTO politika bile eşik üstü tutarı kendi başına YAPMAZ → ikinci onay bekleyen öneriye dönüşür.
        const fe = await fourEyesFor(ctx, tool as never, input);
        if (!auto || fe.needsSecond) {
          const row = await prismaBase.agentAction.create({ data: { tenantId: p.tenantId, userId: p.createdById, tool: p.tool, args: input as object, preview: preview as object[], risk, policyId: p.id, amountCents: fe.amountCents, needsSecond: fe.needsSecond, expiresAt: new Date(now.getTime() + (fe.needsSecond ? SECOND_APPROVAL_TTL_MS : SHADOW_TTL_MS)) } });
          await finish("PROPOSED", { actionId: row.id }); out.proposed++; remaining--;
        } else {
          const row = await prismaBase.agentAction.create({ data: { tenantId: p.tenantId, userId: p.createdById, tool: p.tool, args: input as object, preview: preview as object[], risk, policyId: p.id, status: "APPROVED", via: "autopilot", decidedAt: now, expiresAt: now } });
          try {
            const result = await tool.run(ctx, input);
            await prismaBase.$transaction(async (tx) => {
              await tx.agentAction.updateMany({ where: { id: row.id }, data: { status: "EXECUTED", result: (result ?? {}) as object } });
              await appendAudit(tx, { tenantId: p.tenantId, actorId: p.createdById, action: "agent.action", entity: "AgentAction", entityId: row.id, payload: { tool: p.tool, args: input, via: "autopilot", policyId: p.id, status: "EXECUTED" } as never });
            });
            await prismaBase.agentPolicy.updateMany({ where: { id: p.id }, data: { executedTotal: { increment: 1 } } });
            await finish("EXECUTED", { actionId: row.id }); out.executed++; remaining--;
          } catch (e) {
            const code = e instanceof AppError ? e.code : "internal";
            await prismaBase.agentAction.updateMany({ where: { id: row.id }, data: { status: "FAILED", error: code } });
            await prismaBase.$transaction((tx) => appendAudit(tx, { tenantId: p.tenantId, actorId: p.createdById, action: "agent.action", entity: "AgentAction", entityId: row.id, payload: { tool: p.tool, via: "autopilot", policyId: p.id, status: "FAILED", error: code } }));
            await finish("FAILED", { error: code, actionId: row.id }); out.failed++; fails++;
            if (!(e instanceof AppError)) console.error("autopilot failure", p.id, e);
          }
        }
      } catch (e) {
        // preview/validierung: nicht anwendbar (z. B. schon fakturiert) → überspringen, kein Fehler
        await finish("SKIPPED", { error: e instanceof AppError ? e.code : "internal" }); out.skipped++;
      }
      if (fails >= MAX_FAILS) { await pause(p, "failures"); break; }
    }
    await prismaBase.agentPolicy.updateMany({ where: { id: p.id }, data: { lastRunAt: now } });
  }
  return out;
}

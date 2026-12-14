import { prismaBase } from "../core/tenant-db";
import { can, type Permission, type Role } from "../core/rbac";
import { loadOpenInvoices } from "../payments/payment-service";
import { formatEur } from "../invoicing/format";
import { toolByName } from "./tools";
import type { AgentCtx } from "./types";
import type { Key } from "../../i18n/dict/de";

export interface BriefItem { key: Key; params: Record<string, string | number>; /** tek dokunuşla öneri oluşturulabilecek araç */ propose?: { tool: string; args: Record<string, unknown> } }

/** Proaktif günlük özet: deterministik dedektörler (LLM yok). Yalnızca kullanıcının yetkisi olan konular. */
export async function buildBriefing(a: { tenantId: string; userId: string; role: Role; perms?: ReadonlySet<Permission>; now?: Date; ctx?: AgentCtx }): Promise<BriefItem[]> {
  const now = a.now ?? new Date();
  const items: BriefItem[] = [];
  if (can(a, "invoices:read")) {
    const open = await loadOpenInvoices(a.tenantId);
    const overdue = open.filter((o) => o.dueDate && o.dueDate.getTime() < now.getTime());
    if (overdue.length) items.push({ key: "brief.overdue", params: { n: overdue.length, amount: formatEur(overdue.reduce((s, o) => s + o.openCents, 0)) }, ...(can(a, "invoices:issue") ? { propose: { tool: "run_dunning", args: {} } } : {}) });
  }
  if (can(a, "orders:read")) {
    const day = new Date(now.getTime() - 86400000), three = new Date(now.getTime() - 3 * 86400000);
    const [waiting, unpaid] = await Promise.all([
      prismaBase.order.count({ where: { tenantId: a.tenantId, status: "NEW", placedAt: { lt: day } } }),
      prismaBase.order.count({ where: { tenantId: a.tenantId, paymentStatus: "PENDING", status: { notIn: ["CANCELLED", "RETURNED"] }, placedAt: { lt: three } } }),
    ]);
    if (waiting) items.push({ key: "brief.newOrders", params: { n: waiting } });
    if (unpaid) items.push({ key: "brief.unpaid", params: { n: unpaid } });
  }
  if (can(a, "stock:read") && a.ctx) {
    const low = (await toolByName("stock_status")!.run(a.ctx, { lowOnly: true })) as unknown[];
    if (low.length) items.push({ key: "brief.lowStock", params: { n: low.length } });
  }
  {
    const { listSecondApprovals } = await import("./four-eyes");
    const n = (await listSecondApprovals({ tenantId: a.tenantId, userId: a.userId, role: a.role, perms: a.perms })).filter((x) => x.canAct).length;
    if (n) items.push({ key: "brief.fourEyes", params: { n } });
  }
  if (can(a, "stock:read")) {
    const { loadSuggestions } = await import("../purchasing/purchasing-service");
    const sug = await loadSuggestions(a.tenantId, now);
    if (sug.length) items.push({ key: "brief.reorder", params: { n: sug.length, critical: sug.filter((x) => x.urgency === "critical").length } });
  }
  if (can(a, "orders:read")) {
    const n = await prismaBase.incident.count({ where: { tenantId: a.tenantId, status: "NEEDS_HUMAN" } });
    if (n) items.push({ key: "brief.incidents", params: { n } });
  }
  const [pending, ranToday, failedToday] = await Promise.all([
    prismaBase.agentAction.count({ where: { tenantId: a.tenantId, userId: a.userId, status: "PENDING", expiresAt: { gt: now } } }),
    prismaBase.agentAction.count({ where: { tenantId: a.tenantId, via: "autopilot", status: "EXECUTED", decidedAt: { gte: new Date(now.getTime() - 86400000) } } }),
    prismaBase.agentAction.count({ where: { tenantId: a.tenantId, via: "autopilot", status: "FAILED", decidedAt: { gte: new Date(now.getTime() - 86400000) } } }),
  ]);
  if (pending) items.push({ key: "brief.pending", params: { n: pending } });
  if (ranToday || failedToday) items.push({ key: "brief.autopilot", params: { ok: ranToday, failed: failedToday } });
  if (!items.length) items.push({ key: "brief.allGood", params: {} });
  return items;
}

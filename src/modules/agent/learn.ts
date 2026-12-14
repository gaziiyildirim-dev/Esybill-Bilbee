import { prismaBase } from "../core/tenant-db";
import { ELIGIBLE, type PolicyCondition } from "./policy";

export const MIN_PATTERN = 5, LOOKBACK_DAYS = 30;
export interface Suggestion { signature: string; tool: string; args: Record<string, unknown>; conditions: PolicyCondition[]; count: number }

const roundUp = (n: number, step: number) => Math.ceil(n / step) * step;
const uniform = <T>(a: T[]) => (a.length > 0 && a.every((x) => x === a[0]) ? a[0]! : undefined);

/**
 * ÖĞRENME (deterministik, LLM'siz → denetlenebilir): kullanıcı aynı işlemi, benzer siparişler için en az 5 kez ONAYLADIYSA
 * ortak özellikleri (kanal, ülke, ödendi, tutar üst sınırı) koşula çevirip Autopilot (GÖLGE) önerir. Reddedilen öneri bir daha çıkmaz.
 */
export async function suggestPolicies(a: { tenantId: string; userId: string; now?: Date }): Promise<Suggestion[]> {
  const since = new Date((a.now ?? new Date()).getTime() - LOOKBACK_DAYS * 86400000);
  const orderTools = Object.entries(ELIGIBLE).filter(([, m]) => m.scope === "order").map(([k]) => k);
  const done = await prismaBase.agentAction.findMany({ where: { tenantId: a.tenantId, userId: a.userId, status: "EXECUTED", via: { in: ["click", "voice"] }, policyId: null, tool: { in: orderTools }, decidedAt: { gte: since } }, take: 500 });
  const groups = new Map<string, { tool: string; args: Record<string, unknown>; orderNumbers: string[] }>();
  for (const r of done) {
    const { orderNumber, ...args } = (r.args ?? {}) as Record<string, unknown> & { orderNumber?: string };
    if (typeof orderNumber !== "string") continue;
    const key = `${r.tool}:${JSON.stringify(args)}`;
    const g = groups.get(key) ?? { tool: r.tool, args, orderNumbers: [] };
    g.orderNumbers.push(orderNumber); groups.set(key, g);
  }
  const [dismissed, policies] = await Promise.all([
    prismaBase.agentMemory.findMany({ where: { tenantId: a.tenantId, userId: a.userId, kind: "DISMISSED" }, select: { text: true } }),
    prismaBase.agentPolicy.findMany({ where: { tenantId: a.tenantId, mode: { not: "PAUSED" } }, select: { tool: true, args: true } }),
  ]);
  const dismissedSet = new Set(dismissed.map((d) => d.text));
  const out: Suggestion[] = [];
  for (const [key, g] of groups) {
    if (g.orderNumbers.length < MIN_PATTERN) continue;
    if (policies.some((p) => `${p.tool}:${JSON.stringify(p.args)}` === key)) continue;
    const orders = await prismaBase.order.findMany({ where: { tenantId: a.tenantId, orderNumber: { in: g.orderNumbers } }, include: { channel: true } });
    if (orders.length < MIN_PATTERN) continue;
    const conditions: PolicyCondition[] = [];
    const channel = uniform(orders.map((o) => o.channel?.type ?? "MANUAL"));
    if (channel) conditions.push({ field: "channel", op: "eq", value: channel });
    const country = uniform(orders.map((o) => ((o.shippingAddress as { country?: string }).country ?? "").toUpperCase()));
    if (country) conditions.push({ field: "shippingCountry", op: "eq", value: country });
    if (orders.every((o) => o.paymentStatus === "PAID")) conditions.push({ field: "paid", value: true });
    conditions.push({ field: "totalCents", op: "lte", value: roundUp(Math.max(...orders.map((o) => o.totalCents)), 5000) });
    const signature = `${key}|${JSON.stringify(conditions)}`;
    if (dismissedSet.has(signature)) continue;
    out.push({ signature, tool: g.tool, args: g.args, conditions, count: orders.length });
  }
  return out;
}

export async function dismissSuggestion(a: { tenantId: string; userId: string; signature: string }) {
  await prismaBase.agentMemory.create({ data: { tenantId: a.tenantId, userId: a.userId, kind: "DISMISSED", text: a.signature.slice(0, 1000) } });
}

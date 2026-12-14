import { AppError } from "../core/errors";
import type { Prisma } from "@prisma/client";
import { prismaBase, tenantDb } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { assertCan, type ActorLike, type Role } from "../core/rbac";
import type { Llm } from "../core/llm";
import { evaluate, type OrderContext } from "./evaluate";
import { parseRuleText } from "./parse-rule";
import { RuleDefinition } from "./rule-schema";

/** 1) Cümle → DRAFT kural. Aktif DEĞİLDİR; kullanıcı özeti görüp onaylamalı. */
export async function createRuleFromText(a: { tenantId: string; actorRole: ActorLike; text: string; llm: Llm }) {
  assertCan(a.actorRole, "rules:write");
  const parsed = await parseRuleText(a.text, a.llm);
  if (!parsed.ok) return parsed;
  const rule = await tenantDb(a.tenantId).automationRule.create({
    data: { name: parsed.name, sourceText: a.text, definition: parsed.definition as unknown as Prisma.InputJsonValue, status: "DRAFT" } as never,
  });
  return { ok: true as const, ruleId: rule.id, name: parsed.name, definition: parsed.definition, assumptions: parsed.assumptions };
}

/** 2) Onay → ACTIVE (denetim izine yazılır). */
export async function setRuleStatus(a: { tenantId: string; actorId: string; actorRole: ActorLike; ruleId: string; status: "ACTIVE" | "PAUSED" }) {
  assertCan(a.actorRole, "rules:write");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.automationRule.findFirst({ where: { id: a.ruleId, tenantId: a.tenantId } });
    if (!r) throw new AppError("not_found");
    if (!RuleDefinition.safeParse(r.definition).success) throw new AppError("rule_invalid");
    await tx.automationRule.updateMany({
      where: { id: a.ruleId, tenantId: a.tenantId },
      data: { status: a.status, approvedById: a.status === "ACTIVE" ? a.actorId : r.approvedById },
    });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: `rule.${a.status.toLowerCase()}`, entity: "AutomationRule", entityId: a.ruleId, payload: { name: r.name } });
  });
}

export interface RuleHandlers {
  create_label(orderId: string, carrier: "DHL" | "DPD" | "HERMES" | "GLS" | "DP"): Promise<string>;
  issue_invoice(orderId: string, format: "ZUGFERD" | "XRECHNUNG" | "NONE"): Promise<string>;
  email_invoice_to_customer(orderId: string): Promise<string>;
  add_tag(orderId: string, tag: string): Promise<string>;
  set_free_shipping(orderId: string): Promise<string>;
}

/**
 * 3) Çalıştırma. Her kural/sipariş çifti için en fazla bir kez başarıyla çalışır (idempotent).
 * Bir eylem başarısız olursa o kuralın kalan eylemleri atlanır, diğer kurallar devam eder.
 */
export async function runRulesForOrder(a: { tenantId: string; orderId: string; trigger: RuleDefinition["trigger"]; handlers: RuleHandlers }) {
  const db = tenantDb(a.tenantId);
  const order = await db.order.findFirst({ where: { id: a.orderId }, include: { items: true, channel: true } });
  if (!order) return [];
  const ctx: OrderContext = {
    shippingCountry: (order.shippingAddress as { country?: string }).country ?? "",
    totalCents: order.totalCents,
    channel: order.channel?.type ?? "MANUAL",
    skus: order.items.map((i) => i.sku),
  };

  const rules = await db.automationRule.findMany({ where: { status: "ACTIVE" } });
  const results: { ruleId: string; success: boolean; detail: string[] }[] = [];

  for (const r of rules) {
    const def = RuleDefinition.safeParse(r.definition);
    if (!def.success || def.data.trigger !== a.trigger || !evaluate(def.data, ctx)) continue;
    const done = await prismaBase.ruleRun.findFirst({ where: { ruleId: r.id, orderId: a.orderId, success: true } });
    if (done) continue;

    const detail: string[] = [];
    let success = true;
    for (const act of def.data.actions) {
      try {
        switch (act.type) {
          case "create_label": detail.push(await a.handlers.create_label(a.orderId, act.carrier)); break;
          case "issue_invoice": detail.push(await a.handlers.issue_invoice(a.orderId, act.format)); break;
          case "email_invoice_to_customer": detail.push(await a.handlers.email_invoice_to_customer(a.orderId)); break;
          case "add_tag": detail.push(await a.handlers.add_tag(a.orderId, act.tag)); break;
          case "set_free_shipping": detail.push(await a.handlers.set_free_shipping(a.orderId)); break;
        }
      } catch (e) {
        success = false;
        detail.push(`${act.type} HATA: ${String(e)}`);
        break;
      }
    }
    await prismaBase.ruleRun.create({ data: { ruleId: r.id, orderId: a.orderId, success, detail: detail as unknown as Prisma.InputJsonValue } });
    results.push({ ruleId: r.id, success, detail });
  }
  return results;
}

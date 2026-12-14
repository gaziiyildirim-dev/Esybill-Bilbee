import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { isLang, DEFAULT_LANG } from "../../i18n/config";
import { money, dateFmt } from "../../i18n/format";
import { langForCountry, renderEmail, withReminderExtra } from "../email/templates";
import type { EmailSender } from "../email/types";
import { loadOpenInvoices } from "./payment-service";
import { interestCents, nextDunningLevel, type DunningConfig } from "./dunning";

/** Vadesi geçmiş açık faturalara bir sonraki kademe hatırlatmayı gönderir. Müşteri e-postası yoksa atlanır (listelenir). */
export async function runDunning(a: { tenantId: string; actorId: string; sender: EmailSender; now?: Date; dryRun?: boolean }) {
  const now = a.now ?? new Date();
  const tenant = await prismaBase.tenant.findFirstOrThrow({ where: { id: a.tenantId } });
  const fees = tenant.dunningFeesCents.length === 3 ? tenant.dunningFeesCents : [0, 0, 0];
  const cfg: DunningConfig = { firstAfterDays: tenant.dunningFirstAfterDays, stepDays: tenant.dunningStepDays, maxLevel: 3, feesCents: [fees[0]!, fees[1]!, fees[2]!] };
  const fallback = isLang(tenant.language) ? tenant.language : DEFAULT_LANG;
  const open = (await loadOpenInvoices(a.tenantId)).filter((o) => o.dueDate);
  const sentRows = await prismaBase.dunning.findMany({ where: { tenantId: a.tenantId } });
  const sentMax = new Map<string, number>();
  for (const d of sentRows) sentMax.set(d.invoiceId, Math.max(sentMax.get(d.invoiceId) ?? 0, d.level));

  const result = { sent: [] as { number: string; level: number }[], skippedNoEmail: [] as string[], failed: [] as { number: string; error: string }[] };
  for (const o of open) {
    const level = nextDunningLevel({ dueDate: o.dueDate!, now, openCents: o.openCents, sentLevel: sentMax.get(o.id) ?? 0 }, cfg);
    if (!level) continue;
    if (!o.buyerEmail) { result.skippedNoEmail.push(o.number); continue; }
    if (a.dryRun) { result.sent.push({ number: o.number, level }); continue; }
    const lang = langForCountry(o.country, fallback);
    const fee = cfg.feesCents[level - 1]!;
    const daysOver = Math.floor((now.getTime() - o.dueDate!.getTime()) / 86400000);
    const interest = interestCents(o.openCents, daysOver, tenant.baseRateBp, !!o.isB2b);
    const mail = renderEmail("reminder", lang, { company: tenant.legalName ?? tenant.name, no: o.number, name: o.buyerName, amount: money(o.openCents, lang), due: dateFmt(o.dueDate, lang), level });
    if (fee > 0 || interest > 0) mail.text = withReminderExtra(mail.text, lang, money(fee, lang), money(interest, lang));
    try {
      const r = await a.sender.send({ to: o.buyerEmail, subject: mail.subject, text: mail.text, replyTo: tenant.contactEmail ?? undefined });
      await prismaBase.$transaction(async (tx) => {
        await tx.dunning.create({ data: { tenantId: a.tenantId, invoiceId: o.id, level, feeCents: fee, interestCents: interest } });
        await tx.emailLog.create({ data: { tenantId: a.tenantId, template: `reminder${level}`, toAddress: o.buyerEmail!, subject: mail.subject, entity: "Invoice", entityId: o.id, messageId: r.messageId, status: "SENT" } });
        await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "invoice.dunning", entity: "Invoice", entityId: o.id, payload: { level, to: o.buyerEmail } });
      });
      result.sent.push({ number: o.number, level });
    } catch (e) { result.failed.push({ number: o.number, error: String(e).slice(0, 200) }); }
  }
  return result;
}

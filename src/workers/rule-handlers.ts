import { AppError } from "../modules/core/errors";
import { prismaBase } from "@/modules/core/tenant-db";
import type { Storage } from "@/modules/core/storage";
import { issueInvoiceForOrder } from "@/modules/invoicing/issue";
import type { RuleHandlers } from "@/modules/ai-rules/rule-service";
import { createLabelQueue } from "./queues";
import { sendInvoiceEmail } from "@/modules/email/email-service";
import { emailSender } from "@/lib/deps";

/** Kural eylemlerini gerçek servislere bağlar. Aktörü "system:rules" olarak denetim izine yazar. */
export function makeRuleHandlers(tenantId: string, wormStorage: Storage): RuleHandlers {
  return {
    async create_label(orderId, carrier) {
      const acct = await prismaBase.carrierAccount.findFirst({ where: { tenantId, carrier, active: true } });
      if (!acct) throw new AppError("no_carrier", { carrier });
      await createLabelQueue.add("label", { tenantId, orderId, carrierAccountId: acct.id });
      return `${carrier} etiketi kuyruğa alındı`;
    },
    async issue_invoice(orderId, _format) {
      // Biçim, alıcı türüne göre otomatik seçilir (choose-format); kuraldaki değer yalnızca tercih bilgisidir.
      const r = await issueInvoiceForOrder({ tenantId, actorId: "system:rules", orderId, deps: { wormStorage } });
      return `Fatura ${r.number} kesildi (${r.format})`;
    },
    async email_invoice_to_customer(orderId) {
      const inv = await prismaBase.invoice.findFirst({ where: { tenantId, orderId, kind: "INVOICE", status: "ISSUED" }, orderBy: { createdAt: "desc" } });
      if (!inv) throw new AppError("not_found");
      const r = await sendInvoiceEmail({ tenantId, actorId: "system:rules", invoiceId: inv.id, deps: { sender: emailSender, wormStorage } });
      return `Fatura ${inv.number} → ${r.to}`;
    },
    async add_tag(orderId, tag) {
      await prismaBase.order.updateMany({ where: { id: orderId, tenantId }, data: { tags: { push: tag } } });
      return `Etiket eklendi: ${tag}`;
    },
    async set_free_shipping(orderId) {
      // Kanal siparişinde müşteriden tahsil edilen kargo bedeli değiştirilemez; yalnızca işaretlenir.
      // TODO(sor): kargo maliyetini satıcı üstlenir mantığı ve manuel siparişlerde kargo bedelini sıfırlama
      await prismaBase.order.updateMany({ where: { id: orderId, tenantId }, data: { tags: { push: "free-shipping" } } });
      return "Sipariş 'free-shipping' olarak işaretlendi";
    },
  };
}

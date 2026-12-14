import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import type { Storage } from "../core/storage";
import type { EmailAttachment, EmailSender } from "./types";
import { langForCountry, renderEmail } from "./templates";
import { trackingUrl } from "../shipping/shipment-service";
import { isLang, DEFAULT_LANG } from "../../i18n/config";
import { money, dateFmt } from "../../i18n/format";

interface Deps { sender: EmailSender; wormStorage: Storage }

/**
 * Faturayı / alacak dekontunu müşteriye e-postayla gönderir (PDF + varsa XML ekli).
 * Gönderim sonucu EmailLog'a, başarılıysa denetim izine yazılır. Başarısız gönderim hata fırlatır (kural motoru "failed" kaydeder).
 */
export async function sendInvoiceEmail(a: { tenantId: string; actorId: string; invoiceId: string; deps: Deps; to?: string }) {
  const inv = await prismaBase.invoice.findFirst({ where: { id: a.invoiceId, tenantId: a.tenantId } });
  if (!inv || inv.status !== "ISSUED") throw new AppError("not_found");
  const tenant = await prismaBase.tenant.findFirstOrThrow({ where: { id: a.tenantId } });
  const buyer = inv.buyerSnapshot as { name?: string; company?: string; email?: string; country?: string };
  const to = a.to?.trim() || buyer.email;
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new AppError("email_no_recipient");

  const fallback = isLang(tenant.language) ? tenant.language : DEFAULT_LANG;
  const lang = langForCountry(buyer.country, fallback);
  const tpl = inv.kind === "CREDIT_NOTE" ? "creditNote" : "invoice";
  const mail = renderEmail(tpl, lang, {
    company: tenant.legalName ?? tenant.name, no: inv.number ?? "", name: buyer.company || buyer.name || "",
    amount: money(inv.grossCents, lang, inv.currency), due: inv.dueDate ? dateFmt(inv.dueDate, lang) : "–",
  });

  const attachments: EmailAttachment[] = [];
  if (inv.pdfStorageKey) attachments.push({ filename: `${inv.number}.pdf`, content: await a.deps.wormStorage.get(inv.pdfStorageKey), contentType: "application/pdf" });
  if (inv.xmlStorageKey) attachments.push({ filename: `${inv.number}.xml`, content: await a.deps.wormStorage.get(inv.xmlStorageKey), contentType: "application/xml" });

  let messageId: string | null = null, error: string | null = null;
  try {
    messageId = (await a.deps.sender.send({ to, subject: mail.subject, text: mail.text, replyTo: tenant.contactEmail ?? undefined, attachments })).messageId;
  } catch (e) { error = e instanceof AppError ? e.code : String(e).slice(0, 300); }

  await prismaBase.$transaction(async (tx) => {
    await tx.emailLog.create({ data: { tenantId: a.tenantId, template: tpl, toAddress: to, subject: mail.subject, entity: "Invoice", entityId: inv.id, messageId, status: error ? "FAILED" : "SENT", error } });
    if (!error) await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "invoice.emailed", entity: "Invoice", entityId: inv.id, payload: { to, number: inv.number, messageId } });
  });
  if (error) throw new AppError("email_failed", { msg: error });
  return { messageId: messageId!, to };
}

/** Versandbestätigung mit Sendungsnummer + Tracking-Link. Fehler beim Senden brechen den Versand nie ab (Aufrufer fängt). */
export async function sendShippedEmail(a: { tenantId: string; orderId: string; sender: EmailSender }) {
  const order = await prismaBase.order.findFirst({
    where: { id: a.orderId, tenantId: a.tenantId },
    include: { customer: true, shipments: { orderBy: { createdAt: "desc" }, take: 1, include: { carrierAccount: true } } },
  });
  const sh = order?.shipments[0];
  const to = order?.customer?.email;
  if (!order || !sh?.trackingNumber || !to) throw new AppError("email_no_recipient");
  const tenant = await prismaBase.tenant.findFirstOrThrow({ where: { id: a.tenantId } });
  const country = (order.shippingAddress as { country?: string }).country;
  const lang = langForCountry(country, isLang(tenant.language) ? tenant.language : DEFAULT_LANG);
  const url = trackingUrl(sh.carrierAccount.carrier, sh.trackingNumber);
  const mail = renderEmail("shipped", lang, { company: tenant.legalName ?? tenant.name, no: order.orderNumber, name: order.customer?.name ?? "", tracking: url ? `${sh.trackingNumber}\n${url}` : sh.trackingNumber });
  const r = await a.sender.send({ to, subject: mail.subject, text: mail.text, replyTo: tenant.contactEmail ?? undefined });
  await prismaBase.emailLog.create({ data: { tenantId: a.tenantId, template: "shipped", toAddress: to, subject: mail.subject, entity: "Order", entityId: order.id, messageId: r.messageId, status: "SENT" } });
  return { to };
}

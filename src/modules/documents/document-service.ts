import { randomUUID } from "node:crypto";
import type { DocType, Prisma } from "@prisma/client";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import type { Storage } from "../core/storage";
import { buildInvoiceDraft } from "../invoicing/builder";
import { prepareOrderContext } from "../invoicing/issue";
import { formatNumber } from "../invoicing/format";
import { renderDocumentPdf, type DocLang } from "./pdf";
import { carryPrefix } from "../core/numbering";
import { langForCountry } from "../email/templates";
import { DEFAULT_LANG, isLang } from "../../i18n/config";


/** Belge numarası: yıl bazlı artan, tek SQL ile atomik. (Vergi belgesi değil → GoBD kesintisiz zincir şartı yok.) */
async function nextNumber(tx: Prisma.TransactionClient, tenantId: string, type: DocType, year: number) {
  await tx.docNumberSeries.upsert({ where: { tenantId_type_year: { tenantId, type, year } }, update: {}, create: { tenantId, type, year, prefix: await carryPrefix(tx, tenantId, type) } });
  const rows = await tx.$queryRaw<{ prefix: string; n: number }[]>`
    UPDATE "DocNumberSeries" SET "nextNumber" = "nextNumber" + 1
    WHERE "tenantId" = ${tenantId} AND "type"::text = ${type} AND "year" = ${year}
    RETURNING "prefix", "nextNumber" - 1 AS n`;
  const r = rows[0];
  if (!r) throw new AppError("not_found");
  return formatNumber(r.prefix, year, r.n);
}

export async function createDocumentForOrder(a: {
  tenantId: string; actorId: string; orderId: string; type: DocType; storage: Storage; lang?: DocLang; validDays?: number; now?: Date;
}) {
  const now = a.now ?? new Date();
  const ctx = await prepareOrderContext({ tenantId: a.tenantId, orderId: a.orderId, now });
  const { order, seller, buyer, scheme, tenant } = ctx;
  const draft = buildInvoiceDraft({
    order: {
      orderNumber: order.orderNumber, currency: order.currency, shippingCents: order.shippingCents, placedAt: order.placedAt,
      items: order.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBp: i.taxRateBp })),
    },
    scheme, seller, buyer, issueDate: now, paymentTermsDays: tenant.paymentTermsDays, paid: false,
  });
  const validUntil = a.type === "QUOTE" ? new Date(now.getTime() + (a.validDays ?? 30) * 86400000) : null;
  const year = now.getUTCFullYear();
  const id = randomUUID();

  return prismaBase.$transaction(async (tx) => {
    const number = await nextNumber(tx, a.tenantId, a.type, year);
    const pdf = await renderDocumentPdf({ type: a.type, draft, number, layout: { accent: tenant.pdfAccent, footer: tenant.pdfFooter, logo: tenant.pdfLogo }, lang: a.lang ?? langForCountry(draft.buyer.country, isLang(tenant.language) ? tenant.language : DEFAULT_LANG), validUntil });
    const key = `${a.tenantId}/documents/${a.type.toLowerCase()}/${id}.pdf`;
    await a.storage.put(key, pdf, "application/pdf");
    const row = await tx.businessDocument.create({
      data: {
        id, tenantId: a.tenantId, type: a.type, number, orderId: order.id, customerId: order.customerId, issueDate: now, validUntil,
        netCents: draft.netCents, taxCents: draft.taxCents, grossCents: draft.grossCents,
        lines: draft.lines as unknown as Prisma.InputJsonValue, buyerSnapshot: buyer as unknown as Prisma.InputJsonValue,
        sellerSnapshot: seller as unknown as Prisma.InputJsonValue, pdfStorageKey: key,
      },
    });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: `document.${a.type.toLowerCase()}`, entity: "BusinessDocument", entityId: id, payload: { number, orderId: order.id } });
    return row;
  }, { timeout: 30_000 });
}

/** Teklif kabul edildi → sipariş onayı üretir. */
export async function acceptQuote(a: { tenantId: string; actorId: string; documentId: string; storage: Storage }) {
  const q = await prismaBase.businessDocument.findFirst({ where: { id: a.documentId, tenantId: a.tenantId, type: "QUOTE" } });
  if (!q || !q.orderId) throw new AppError("not_found");
  if (q.status === "ACCEPTED") throw new AppError("quote_done");
  await prismaBase.businessDocument.updateMany({ where: { id: q.id, tenantId: a.tenantId }, data: { status: "ACCEPTED" } });
  return createDocumentForOrder({ tenantId: a.tenantId, actorId: a.actorId, orderId: q.orderId, type: "ORDER_CONFIRMATION", storage: a.storage });
}

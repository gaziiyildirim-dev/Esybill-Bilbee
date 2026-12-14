import { AppError } from "../../core/errors";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismaBase, tenantDb } from "../../core/tenant-db";
import { appendAudit } from "../../core/audit-service";
import type { Llm } from "../../core/llm";
import type { Storage } from "../../core/storage";
import { checkLimit, type Plan } from "../../billing/plans";
import { inputTaxKey, payableAccount, type AccountOverrides } from "../accounts";
import { extractInbound } from "./extract";

/** E-posta yönlendirme veya sürükle-bırak: dosya → depola (WORM) → çıkar → NEEDS_REVIEW/PARSED. Aynı dosya iki kez işlenmez. */
export async function receiveInboundDocument(a: {
  tenantId: string; plan: Plan; source: "email" | "upload"; fileName: string; mime: string; bytes: Uint8Array;
  llm: Llm; wormStorage: Storage;
}) {
  const sha256 = createHash("sha256").update(a.bytes).digest("hex");
  const dup = await prismaBase.inboundDocument.findFirst({ where: { tenantId: a.tenantId, sha256 } });
  if (dup) return { id: dup.id, duplicate: true as const, status: dup.status };

  // Aylık kota (AI maliyeti). Yapılandırılmış XML ücretsiz olduğu için sayılmaz.
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const used = await prismaBase.inboundDocument.count({
    where: { tenantId: a.tenantId, createdAt: { gte: monthStart }, aiExtraction: { path: ["method"], equals: "ai" } },
  });
  const isXml = a.mime.includes("xml");
  if (!isXml) {
    const c = checkLimit(a.plan, "aiDocs", used);
    if (!c.ok) throw new AppError("inbound_limit", { limit: c.limit ?? "∞", upgrade: c.suggestUpgradeTo ?? "-" });
  }

  const key = `${a.tenantId}/inbound/${sha256}-${a.fileName.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  await a.wormStorage.put(key, a.bytes, a.mime); // GoBD: gelen belge de 10 yıl saklanır

  const ex = await extractInbound({ bytes: a.bytes, mime: a.mime }, a.llm);

  // Aynı tedarikçiden önceki onaylardan hesap önerisi (öğrenen, ama yalnızca öneri)
  let suggestedAccount: string | null = null;
  if (ex.doc?.supplierVatId) {
    const prev = await prismaBase.inboundDocument.findFirst({
      where: { tenantId: a.tenantId, supplierVatId: ex.doc.supplierVatId, status: "APPROVED", suggestedAccount: { not: null } },
      orderBy: { createdAt: "desc" },
    });
    suggestedAccount = prev?.suggestedAccount ?? null;
  }

  const d = ex.doc;
  const row = await prismaBase.inboundDocument.create({
    data: {
      tenantId: a.tenantId, source: a.source, storageKey: key, sha256, status: ex.status,
      supplierName: d?.supplierName || null, supplierVatId: d?.supplierVatId ?? null, docNumber: d?.docNumber ?? null,
      docDate: d?.docDate ? new Date(d.docDate) : null, netCents: d?.netCents ?? null, taxCents: d?.taxCents ?? null,
      grossCents: d?.grossCents ?? null, currency: d?.currency ?? null, confidence: d?.confidence ?? null,
      aiExtraction: { method: d?.method ?? null, doc: d, reasons: ex.reasons } as unknown as Prisma.InputJsonValue,
      suggestedAccount,
    },
  });
  return { id: row.id, duplicate: false as const, status: row.status, reasons: ex.reasons };
}

/**
 * Onay = insan kararı. Gider hesabını kullanıcı seçer (AI hesap numarası üretmez).
 * Defter: Soll gider hesabı / Haben Verbindlichkeiten, KDV oran grubu başına BU-Schlüssel (Vorsteuer).
 * TODO(sor): §13b ters ibraz, yabancı para ve AB'den alımlar bu sürümde desteklenmez → hata verir.
 */
export async function approveInboundDocument(a: { tenantId: string; actorId: string; docId: string; expenseAccount: string }) {
  if (!/^\d{4,8}$/.test(a.expenseAccount)) throw new AppError("account_format");

  return prismaBase.$transaction(async (tx) => {
    const doc = await tx.inboundDocument.findFirst({ where: { id: a.docId, tenantId: a.tenantId } });
    if (!doc) throw new AppError("not_found");
    if (doc.status === "APPROVED") throw new AppError("doc_approved");
    const meta = doc.aiExtraction as { doc?: { documentType: string; taxGroups: { rateBp: number; netCents: number; taxCents: number }[] } } | null;
    const parsed = meta?.doc;
    if (!parsed || doc.grossCents == null || !doc.docDate) throw new AppError("doc_incomplete");
    if ((doc.currency ?? "EUR") !== "EUR") throw new AppError("currency");

    const tenant = await tx.tenant.findFirst({ where: { id: a.tenantId }, select: { chartOfAccounts: true, accountOverrides: true } });
    const chart = tenant?.chartOfAccounts ?? "SKR03";
    const ov = (tenant?.accountOverrides ?? null) as AccountOverrides;
    const payable = payableAccount(chart, ov);
    const credit = parsed.documentType === "credit_note";
    const groups = parsed.taxGroups.length ? parsed.taxGroups : [{ rateBp: 0, netCents: doc.netCents ?? doc.grossCents, taxCents: 0 }];

    for (const g of groups) {
      await tx.ledgerEntry.create({
        data: {
          tenantId: a.tenantId, bookingDate: doc.docDate, account: a.expenseAccount, counterAccount: payable,
          amountCents: BigInt(g.netCents + g.taxCents), debitCredit: credit ? "H" : "S",
          taxKey: inputTaxKey(g.rateBp, ov), text: `${doc.supplierName ?? "Lieferant"} ${doc.docNumber ?? ""}`.trim().slice(0, 60),
          documentRef: doc.docNumber, inboundDocId: doc.id,
        },
      });
    }
    await tx.inboundDocument.updateMany({
      where: { id: doc.id, tenantId: a.tenantId },
      data: { status: "APPROVED", approvedById: a.actorId, suggestedAccount: a.expenseAccount },
    });
    await appendAudit(tx, {
      tenantId: a.tenantId, actorId: a.actorId, action: "inbound.approved", entity: "InboundDocument", entityId: doc.id,
      payload: { sha256: doc.sha256, grossCents: doc.grossCents, account: a.expenseAccount },
    });
    return { ok: true as const };
  });
}

export async function rejectInboundDocument(a: { tenantId: string; actorId: string; docId: string }) {
  await tenantDb(a.tenantId).inboundDocument.updateMany({ where: { id: a.docId, status: { not: "APPROVED" } }, data: { status: "REJECTED" } as never });
}

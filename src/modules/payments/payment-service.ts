import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { parseBankFile } from "./parse-bank";
import { matchPayment, openAmount, type OpenInvoice } from "./match";

/** Açık kalemler: ISSUED INVOICE'lar, ödemeler ve alacak dekontları düşülmüş kalan tutar > 0. */
export async function loadOpenInvoices(tenantId: string): Promise<(OpenInvoice & { dueDate: Date | null; grossCents: number; buyerEmail?: string; country?: string; isB2b?: boolean })[]> {
  const invs = await prismaBase.invoice.findMany({
    where: { tenantId, kind: "INVOICE", status: "ISSUED", currency: "EUR" }, // yabancı para faturaları EUR banka eşleştirmesine/nakit akışına girmez (elle takip)
    select: { id: true, number: true, grossCents: true, paidCents: true, dueDate: true, buyerSnapshot: true, corrections: { select: { grossCents: true } } },
  });
  const pays = await prismaBase.payment.groupBy({ by: ["invoiceId"], where: { tenantId, invoiceId: { not: null }, matchStatus: "MATCHED" }, _sum: { amountCents: true } });
  const paid = new Map(pays.map((p) => [p.invoiceId!, p._sum.amountCents ?? 0]));
  return invs.map((i) => {
    const b = i.buyerSnapshot as { name?: string; company?: string; email?: string; country?: string };
    const credits = i.corrections.reduce((s, c) => s - c.grossCents, 0);
    return { id: i.id, number: i.number ?? "", grossCents: i.grossCents, dueDate: i.dueDate, buyerName: b.company ?? b.name ?? "", buyerEmail: b.email, country: b.country, isB2b: !!b.company,
      openCents: openAmount(i, paid.get(i.id) ?? 0, credits) };
  }).filter((i) => i.openCents > 0);
}

export async function importBankFile(a: { tenantId: string; actorId: string; fileName: string; text: string }) {
  const entries = parseBankFile(a.fileName, a.text);
  const open = await loadOpenInvoices(a.tenantId);
  let matched = 0, unmatched = 0, duplicates = 0;
  for (const e of entries) {
    const exists = await prismaBase.payment.findFirst({ where: { tenantId: a.tenantId, fingerprint: e.fingerprint }, select: { id: true } });
    if (exists) { duplicates++; continue; }
    const m = matchPayment(e, open);
    await prismaBase.$transaction(async (tx) => {
      const row = await tx.payment.create({
        data: { tenantId: a.tenantId, invoiceId: m.invoiceId, amountCents: e.amountCents, bookedAt: e.bookedAt, source: a.fileName.toLowerCase().endsWith(".xml") ? "CAMT" : "BANK_CSV",
          payerName: e.payerName ?? null, reference: e.reference, fingerprint: e.fingerprint, matchStatus: m.status },
      });
      await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "payment.imported", entity: "Payment", entityId: row.id, payload: { amountCents: e.amountCents, invoiceId: m.invoiceId, note: m.note ?? null } });
    });
    if (m.status === "MATCHED") { matched++; const o = open.find((x) => x.id === m.invoiceId); if (o) o.openCents -= e.amountCents; } else unmatched++;
  }
  return { total: entries.length, matched, unmatched, duplicates };
}

export async function assignPayment(a: { tenantId: string; actorId: string; paymentId: string; invoiceId: string | null }) {
  const p = await prismaBase.payment.findFirst({ where: { id: a.paymentId, tenantId: a.tenantId } });
  if (!p) throw new AppError("not_found");
  if (a.invoiceId) {
    const inv = await prismaBase.invoice.findFirst({ where: { id: a.invoiceId, tenantId: a.tenantId, kind: "INVOICE" }, select: { id: true } });
    if (!inv) throw new AppError("not_found");
  }
  await prismaBase.$transaction(async (tx) => {
    await tx.payment.updateMany({ where: { id: p.id, tenantId: a.tenantId }, data: a.invoiceId ? { invoiceId: a.invoiceId, matchStatus: "MATCHED" } : { invoiceId: null, matchStatus: "IGNORED" } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: a.invoiceId ? "payment.assigned" : "payment.ignored", entity: "Payment", entityId: p.id, payload: { invoiceId: a.invoiceId } });
  });
}

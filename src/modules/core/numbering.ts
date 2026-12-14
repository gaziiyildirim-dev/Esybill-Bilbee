import type { Prisma } from "@prisma/client";
import { prismaBase } from "./tenant-db";
import { appendAudit } from "./audit-service";
import { AppError } from "./errors";

export type SeriesKey = "INVOICE" | "CREDIT_NOTE" | "QUOTE" | "ORDER_CONFIRMATION" | "DELIVERY_NOTE" | "PROFORMA";
export const SERIES_KEYS: SeriesKey[] = ["INVOICE", "CREDIT_NOTE", "QUOTE", "ORDER_CONFIRMATION", "DELIVERY_NOTE", "PROFORMA"];
export const DEFAULT_PREFIX: Record<SeriesKey, string> = { INVOICE: "RE-", CREDIT_NOTE: "GS-", QUOTE: "AN-", ORDER_CONFIRMATION: "AB-", DELIVERY_NOTE: "LS-", PROFORMA: "PF-" };
export const validPrefix = (p: string) => /^[A-Za-z0-9._/-]{0,12}$/.test(p);
const isTax = (k: SeriesKey): k is "INVOICE" | "CREDIT_NOTE" => k === "INVOICE" || k === "CREDIT_NOTE";

/** Yeni yıl serisi açılırken bir önceki serinin ön ekini devral (yoksa varsayılan). */
export async function carryPrefix(tx: Prisma.TransactionClient, tenantId: string, key: SeriesKey): Promise<string> {
  const last = isTax(key)
    ? await tx.numberSeries.findFirst({ where: { tenantId, kind: key }, orderBy: { year: "desc" }, select: { prefix: true } })
    : await tx.docNumberSeries.findFirst({ where: { tenantId, type: key }, orderBy: { year: "desc" }, select: { prefix: true } });
  return last?.prefix ?? DEFAULT_PREFIX[key];
}

export async function getSeries(tenantId: string, year: number): Promise<Record<SeriesKey, { prefix: string; nextNumber: number }>> {
  const [inv, docs] = await Promise.all([
    prismaBase.numberSeries.findMany({ where: { tenantId }, orderBy: { year: "desc" } }),
    prismaBase.docNumberSeries.findMany({ where: { tenantId }, orderBy: { year: "desc" } }),
  ]);
  const out = {} as Record<SeriesKey, { prefix: string; nextNumber: number }>;
  for (const k of SERIES_KEYS) {
    const rows = (isTax(k) ? inv.filter((r) => r.kind === k) : docs.filter((r) => r.type === k)) as { prefix: string; year: number; nextNumber: number }[];
    const cur = rows.find((r) => r.year === year);
    out[k] = { prefix: cur?.prefix ?? rows[0]?.prefix ?? DEFAULT_PREFIX[k], nextNumber: cur?.nextNumber ?? 1 };
  }
  return out;
}

/**
 * Ön ek ve sonraki numarayı ayarlar (ör. başka programdan geçişte). Sayaç yalnızca ARTIRILABİLİR; böylece verilmiş
 * numaralar asla tekrar kullanılmaz (GoBD: benzersiz, izlenebilir). Atlanan aralık denetim kaydına yazılır.
 */
export async function saveSeries(a: { tenantId: string; actorId: string; key: SeriesKey; prefix: string; nextNumber: number; year: number }) {
  if (!validPrefix(a.prefix)) throw new AppError("series_prefix");
  if (!Number.isInteger(a.nextNumber) || a.nextNumber < 1 || a.nextNumber > 99_999_999) throw new AppError("series_number");
  await prismaBase.$transaction(async (tx) => {
    let cur: number;
    if (isTax(a.key)) {
      await tx.numberSeries.upsert({ where: { tenantId_kind_year: { tenantId: a.tenantId, kind: a.key, year: a.year } }, update: {}, create: { tenantId: a.tenantId, kind: a.key, year: a.year, prefix: a.prefix } });
      const rows = await tx.$queryRaw<{ nextNumber: number }[]>`SELECT "nextNumber" FROM "NumberSeries" WHERE "tenantId" = ${a.tenantId} AND "kind"::text = ${a.key} AND "year" = ${a.year} FOR UPDATE`;
      cur = rows[0]?.nextNumber ?? 1;
      if (a.nextNumber < cur) throw new AppError("series_lower", { min: cur });
      await tx.numberSeries.updateMany({ where: { tenantId: a.tenantId, kind: a.key, year: a.year }, data: { prefix: a.prefix, nextNumber: a.nextNumber } });
    } else {
      await tx.docNumberSeries.upsert({ where: { tenantId_type_year: { tenantId: a.tenantId, type: a.key, year: a.year } }, update: {}, create: { tenantId: a.tenantId, type: a.key, year: a.year, prefix: a.prefix } });
      const rows = await tx.$queryRaw<{ nextNumber: number }[]>`SELECT "nextNumber" FROM "DocNumberSeries" WHERE "tenantId" = ${a.tenantId} AND "type"::text = ${a.key} AND "year" = ${a.year} FOR UPDATE`;
      cur = rows[0]?.nextNumber ?? 1;
      if (a.nextNumber < cur) throw new AppError("series_lower", { min: cur });
      await tx.docNumberSeries.updateMany({ where: { tenantId: a.tenantId, type: a.key, year: a.year }, data: { prefix: a.prefix, nextNumber: a.nextNumber } });
    }
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "series.update", entity: "NumberSeries", entityId: a.key, payload: { year: a.year, prefix: a.prefix, from: cur, to: a.nextNumber } });
  });
}

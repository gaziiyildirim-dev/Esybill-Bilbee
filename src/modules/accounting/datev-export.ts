import { AppError } from "../core/errors";
import { prismaBase, tenantDb } from "../core/tenant-db";
import { buildDatevCsv, datevFileName } from "./datev";

/** Dönem içindeki defter kayıtlarını DATEV Buchungsstapel CSV'sine çevirir. Çağıran `accounting:export` yetkisini doğrulamış olmalı. */
export async function exportDatevForPeriod(args: { tenantId: string; from: Date; to: Date }) {
  const db = tenantDb(args.tenantId);
  const t = await prismaBase.tenant.findFirst({ where: { id: args.tenantId } });
  if (!t?.datevConsultantNo || !t.datevClientNo) throw new AppError("datev_numbers");

  const entries = await db.ledgerEntry.findMany({
    where: { bookingDate: { gte: args.from, lte: args.to } },
    orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
  });

  const fyStart = new Date(Date.UTC(args.from.getUTCFullYear(), t.fiscalYearStartMonth - 1, 1));
  const csv = buildDatevCsv(
    entries.map((e) => ({
      amountCents: e.amountCents, debitCredit: e.debitCredit as "S" | "H", account: e.account, counterAccount: e.counterAccount,
      taxKey: e.taxKey, bookingDate: e.bookingDate, documentRef: e.documentRef ?? "", text: e.text,
    })),
    {
      consultantNo: t.datevConsultantNo, clientNo: t.datevClientNo, fiscalYearStart: fyStart, accountLength: 4,
      from: args.from, to: args.to, chart: t.chartOfAccounts === "SKR04" ? "04" : "03",
    },
  );
  return { fileName: datevFileName(args.from, args.to), csv, count: entries.length };
}

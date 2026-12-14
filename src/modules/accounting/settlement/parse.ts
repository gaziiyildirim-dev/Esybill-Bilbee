import { AppError } from "../../core/errors";
import { decimalToCents } from "../../invoicing/decimal";

/** "1.234,56" / "1,234.56" / "-12,34" / "12.34" → cent. Amazon DE raporları virgüllü ondalık kullanabilir. */
export function parseLocaleAmount(raw: string): number {
  let t = raw.trim();
  if (!t) return 0;
  const neg = t.startsWith("-");
  t = t.replace(/^[-+]/, "").replace(/\s/g, "");
  const lastComma = t.lastIndexOf(",");
  const lastDot = t.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    t = lastComma > lastDot ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (lastComma >= 0) {
    t = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(t)) {
    t = t.replace(/\./g, ""); // "1.234" → binlik
  }
  const c = decimalToCents(t);
  return neg ? -c : c;
}

function parseDate(s: string | undefined): Date | null {
  if (!s) return null;
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return new Date(Date.UTC(+iso[1]!, +iso[2]! - 1, +iso[3]!));
  const de = /(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
  if (de) return new Date(Date.UTC(+de[3]!, +de[2]! - 1, +de[1]!));
  return null;
}

export type LineKind = "sale" | "fee" | "refund" | "promotion" | "other";

export interface SettlementLineParsed {
  orderId: string | null;
  kind: LineKind;
  amountType: string;
  amountDescription: string;
  amountCents: number;
  sku?: string;
  postedDate: Date | null;
}

export interface SettlementParsed {
  settlementId: string;
  periodStart: Date;
  periodEnd: Date;
  depositDate: Date | null;
  totalCents: number;
  currency: string;
  lines: SettlementLineParsed[];
}

function classify(transactionType: string, amountType: string): LineKind {
  const refund = /refund/i.test(transactionType);
  if (/^itemprice$/i.test(amountType)) return refund ? "refund" : "sale";
  if (/^itemfees$/i.test(amountType)) return "fee";
  if (/^promotion$/i.test(amountType)) return "promotion";
  return "other";
}

/**
 * Amazon "Settlement Report V2 Flat File" (TSV). Sütunlar başlık adına göre okunur, sıraya değil.
 * İlk veri satırı özet satırıdır (settlement-id, tarihler, total-amount); sonrakiler işlem satırlarıdır.
 * TODO(sor): Gerçek bir hesap raporuyla (DE ve EN başlıklı) doğrulayın; farklı başlık adları için eşleme ekleyin.
 */
export function parseAmazonSettlement(tsv: string): SettlementParsed {
  const rows = tsv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim().length);
  if (rows.length < 2) throw new AppError("settlement_empty");
  const header = rows[0]!.split("\t").map((h) => h.trim().toLowerCase());
  const idx = (n: string) => header.indexOf(n);
  const need = ["settlement-id", "total-amount", "currency", "amount-type", "amount", "order-id"];
  const missing = need.filter((n) => idx(n) < 0);
  if (missing.length) throw new AppError("settlement_headers", { missing: missing.join(", ") });

  const get = (cols: string[], n: string) => (idx(n) >= 0 ? (cols[idx(n)] ?? "").trim() : "");
  let summary: Pick<SettlementParsed, "settlementId" | "periodStart" | "periodEnd" | "depositDate" | "totalCents" | "currency"> | null = null;
  const lines: SettlementLineParsed[] = [];

  for (const row of rows.slice(1)) {
    const c = row.split("\t");
    const txType = get(c, "transaction-type");
    if (!txType && !summary && get(c, "total-amount")) {
      const start = parseDate(get(c, "settlement-start-date"));
      const end = parseDate(get(c, "settlement-end-date"));
      if (!start || !end) throw new AppError("settlement_dates");
      summary = {
        settlementId: get(c, "settlement-id"), periodStart: start, periodEnd: end,
        depositDate: parseDate(get(c, "deposit-date")), totalCents: parseLocaleAmount(get(c, "total-amount")),
        currency: get(c, "currency") || "EUR",
      };
      continue;
    }
    if (!get(c, "amount")) continue;
    const amountType = get(c, "amount-type");
    lines.push({
      orderId: get(c, "order-id") || null,
      kind: classify(txType, amountType),
      amountType, amountDescription: get(c, "amount-description"),
      amountCents: parseLocaleAmount(get(c, "amount")),
      sku: get(c, "sku") || undefined,
      postedDate: parseDate(get(c, "posted-date")),
    });
  }
  if (!summary) throw new AppError("settlement_summary");
  return { ...summary, lines };
}

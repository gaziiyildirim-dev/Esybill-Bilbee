import { AppError } from "../core/errors";
import { splitCsvLine } from "../payments/parse-bank";

export interface CustomerRow { name: string; company?: string; email?: string; vatId?: string; line1: string; postalCode: string; city: string; country: string }
export interface ParsedCustomers { rows: CustomerRow[]; skipped: number; line: number[] }

const H = {
  name: ["name", "kunde", "ad", "nombre", "имя", "姓名"],
  company: ["firma", "company", "şirket", "empresa", "компания", "公司"],
  email: ["e-mail", "email", "mail", "e-posta", "correo", "почта"],
  vatId: ["ust-idnr", "ust-id", "vat", "vat id", "vergi", "nif"],
  line1: ["strasse", "straße", "street", "address", "adres", "dirección", "улица"],
  postalCode: ["plz", "postal", "zip", "posta kodu", "código postal", "индекс"],
  city: ["ort", "stadt", "city", "şehir", "ciudad", "город"],
  country: ["land", "country", "ülke", "país", "страна"],
};
export const MAX_CUSTOMER_ROWS = 5000;

const clean = (v: string | undefined) => {
  const s = (v ?? "").trim().replace(/^'(?=[=+\-@])/, ""); // Export-Escape rückgängig machen
  return s;
};

/** Müşteri CSV: başlıktan sütunları bulur; Name (veya Firma) zorunlu, ülke boşsa DE. Geçersiz satırlar atlanır. */
export function parseCustomersCsv(text: string): ParsedCustomers {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new AppError("customer_csv");
  if (lines.length - 1 > MAX_CUSTOMER_ROWS) throw new AppError("customer_csv_big", { max: MAX_CUSTOMER_ROWS });
  const sep = [";", ",", "\t"].map((s) => [s, lines[0]!.split(s).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const head = splitCsvLine(lines[0]!, sep).map((h) => h.toLowerCase());
  const find = (names: string[]) => head.findIndex((h) => names.some((n) => h === n));
  const ix = Object.fromEntries(Object.entries(H).map(([k, v]) => [k, find(v)])) as Record<keyof typeof H, number>;
  if (ix.name < 0 && ix.company < 0) throw new AppError("customer_csv");
  const rows: CustomerRow[] = []; const line: number[] = []; let skipped = 0;
  lines.slice(1).forEach((l, n) => {
    const c = splitCsvLine(l, sep);
    const g = (k: keyof typeof H) => (ix[k] >= 0 ? clean(c[ix[k]]) : "");
    const company = g("company"); const name = g("name") || company;
    const email = g("email").toLowerCase();
    const country = (g("country") || "DE").toUpperCase();
    if (!name || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || !/^[A-Z]{2}$/.test(country)) { skipped++; return; }
    rows.push({ name: name.slice(0, 200), company: company.slice(0, 200) || undefined, email: email || undefined, vatId: g("vatId").replace(/\s/g, "").toUpperCase() || undefined, line1: g("line1").slice(0, 200), postalCode: g("postalCode").slice(0, 20), city: g("city").slice(0, 100), country });
    line.push(n + 2);
  });
  return { rows, skipped, line };
}

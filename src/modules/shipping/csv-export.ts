/** Kargo portalı toplu içe aktarma için genel CSV (UTF-8, noktalı virgül). Sütun adları portalda eşlenebilir; DPD/GLS/Hermes portalları kendi şablonlarını ister. */
export interface ShipRow {
  orderNumber: string; name: string; company?: string; line1: string; line2?: string; postalCode: string; city: string; country: string;
  email?: string; weightGrams: number;
}
const esc = (v: string | number | undefined) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV/Formel-Injektion verhindern
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function shipmentsCsv(rows: ShipRow[]): string {
  const head = ["Referenz", "Name", "Firma", "Strasse", "Adresszusatz", "PLZ", "Ort", "Land", "E-Mail", "Gewicht_kg"];
  const body = rows.map((r) => [r.orderNumber, r.name, r.company, r.line1, r.line2, r.postalCode, r.city, r.country, r.email, (r.weightGrams / 1000).toFixed(2)].map(esc).join(";"));
  return "﻿" + [head.join(";"), ...body].join("\r\n") + "\r\n";
}

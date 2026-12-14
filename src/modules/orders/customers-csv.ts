const esc = (v: string) => {
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV/Formel-Injektion verhindern
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function customersCsv(rows: { name: string; company: string; email: string; vatId: string; line1: string; postalCode: string; city: string; country: string }[]) {
  const head = ["Name", "Firma", "E-Mail", "USt-IdNr", "Strasse", "PLZ", "Ort", "Land"];
  return "﻿" + [head.join(";"), ...rows.map((r) => [r.name, r.company, r.email, r.vatId, r.line1, r.postalCode, r.city, r.country].map(esc).join(";"))].join("\r\n") + "\r\n";
}

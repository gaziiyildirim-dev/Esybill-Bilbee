/** cent → "12.34" (XML/DATEV dışı; nokta ondalık). */
export function centsToDecimal(c: number): string {
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(c);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Birim net fiyat: net/adet, en fazla 4 ondalık, en az 2. Float'sız. */
export function unitPriceDecimal(netCents: number, qty: number): string {
  const p = Math.round((Math.abs(netCents) * 100) / Math.abs(qty)); // 1/10000 birim
  const whole = Math.floor(p / 10000);
  let frac = String(p % 10000).padStart(4, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${whole}.${frac}`;
}

/** cent → "1.234,56 €" (PDF için, Alman biçimi). */
export function formatEur(c: number): string {
  const s = centsToDecimal(Math.abs(c));
  const [w, f] = s.split(".") as [string, string];
  return `${c < 0 ? "-" : ""}${w.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${f} €`;
}

/** Belge para birimine göre PDF biçimi (EUR → formatEur; diğerleri Alman sayı biçimi + ISO sembol). */
export function formatMoney(c: number, currency: string): string {
  if (currency === "EUR") return formatEur(c);
  try { return new Intl.NumberFormat("de-DE", { style: "currency", currency }).format(c / 100).replace(/\u00a0/g, " "); } catch { return `${centsToDecimal(c)} ${currency}`; }
}

export const yyyymmdd = (d: Date) =>
  `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;

export const formatDateDe = (d: Date) =>
  `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;

export const formatNumber = (prefix: string, year: number, n: number) => `${prefix}${year}-${String(n).padStart(5, "0")}`;

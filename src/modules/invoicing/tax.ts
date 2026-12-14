export type TaxScheme =
  | "STANDARD" | "REDUCED" | "OSS" | "REVERSE_CHARGE" | "EXPORT_ZERO" | "EXEMPT";

const EU = new Set([
  "AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT",
  "LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE",
]);

export interface TaxContext {
  sellerCountry: string;
  buyerCountry: string;
  buyerIsBusiness: boolean;
  buyerVatIdValid: boolean; // VIES sonucu
  ossEnabled: boolean;
  smallBusiness: boolean; // §19 UStG
  reducedRate?: boolean;
}

/** Hangi KDV rejimi uygulanır? Oran değeri TaxRule tablosundan okunur (kodda sabit yok). */
export function determineScheme(c: TaxContext): TaxScheme {
  if (c.smallBusiness) return "EXEMPT";
  if (!EU.has(c.buyerCountry)) return "EXPORT_ZERO";
  if (c.buyerCountry === c.sellerCountry) return c.reducedRate ? "REDUCED" : "STANDARD";
  if (c.buyerIsBusiness && c.buyerVatIdValid) return "REVERSE_CHARGE";
  return c.ossEnabled ? "OSS" : "STANDARD";
}

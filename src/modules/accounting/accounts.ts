import { AppError } from "../core/errors";
import type { TaxScheme } from "../invoicing/tax";

export type AccountOverrides = Record<string, string> | null | undefined;

/**
 * Hesap eşlemesi. Varsayılanlar yalnızca SKR03 içindir ve YAYINA ALMADAN ÖNCE Steuerberater tarafından onaylanmalıdır.
 * Diğer durumlarda (SKR04, OSS) Tenant.accountOverrides ile açıkça verilmelidir; tahmin yürütmeyiz.
 * Anahtarlar: RECEIVABLE, "S19", "S7", "IC", "EXPORT", "EXEMPT", "OSS".
 */
const SKR03: Record<string, string> = {
  RECEIVABLE: "10000", // Sammeldebitor. TODO(sor): müşteri bazlı Personenkonto
  S19: "8400",
  S7: "8300",
  IC: "8125", // steuerfreie innergemeinschaftliche Lieferungen
  EXPORT: "8120", // steuerfreie Umsätze §4 Nr. 1a UStG
  EXEMPT: "8195", // Erlöse als Kleinunternehmer §19
  PAYABLE: "1600", // Verbindlichkeiten aus Lieferungen und Leistungen. TODO(sor): Steuerberater onayı
};

/** Gelen faturada Vorsteuer BU-Schlüssel. Varsayılanlar (7% → 8, 19% → 9) Steuerberater ile teyit edilmelidir. */
const INPUT_TAX_KEYS: Record<number, string> = { 700: "8", 1900: "9" };
export function inputTaxKey(rateBp: number, o: AccountOverrides): string | null {
  if (rateBp === 0) return null;
  const k = o?.[`BU_${rateBp}`] ?? INPUT_TAX_KEYS[rateBp];
  if (!k) throw new AppError("bu_missing", { rate: rateBp / 100 });
  return k;
}
export const payableAccount = (chart: string, o: AccountOverrides) => resolveAccount(chart, "PAYABLE", o);


function keyFor(scheme: TaxScheme, rateBp: number): string {
  switch (scheme) {
    case "REVERSE_CHARGE": return "IC";
    case "EXPORT_ZERO": return "EXPORT";
    case "EXEMPT": return "EXEMPT";
    case "OSS": return "OSS";
    default:
      if (rateBp === 1900) return "S19";
      if (rateBp === 700) return "S7";
      return `S${rateBp}`;
  }
}

export function resolveAccount(chart: string, key: string, overrides: AccountOverrides): string {
  const o = overrides?.[key];
  if (o) return o;
  if (chart === "SKR03" && SKR03[key]) return SKR03[key]!;
  throw new AppError("account_mapping", { chart, key });
}

export const receivableAccount = (chart: string, o: AccountOverrides) => resolveAccount(chart, "RECEIVABLE", o);
export const revenueAccount = (chart: string, scheme: TaxScheme, rateBp: number, o: AccountOverrides) =>
  resolveAccount(chart, keyFor(scheme, rateBp), o);

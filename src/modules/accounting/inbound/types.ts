export interface TaxGroup { rateBp: number; netCents: number; taxCents: number }

/** Gelen belgeden çıkarılan normalize veri. AI ya da deterministik XML ayrıştırıcıdan gelir. */
export interface ExtractedDoc {
  documentType: "invoice" | "credit_note" | "other";
  supplierName: string;
  supplierVatId?: string;
  docNumber?: string;
  docDate?: string; // YYYY-MM-DD
  currency?: string;
  netCents: number;
  taxCents: number;
  grossCents: number;
  taxGroups: TaxGroup[];
  iban?: string;
  expenseCategory?: string; // yalnızca öneri metni; hesap numarası değil
  confidence: number; // 0..1 (XML: 1)
  method: "cii-xml" | "ubl-xml" | "ai";
}

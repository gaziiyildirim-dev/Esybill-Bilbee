import type { TaxScheme } from "./tax";

export interface Party {
  name: string;
  company?: string;
  line1: string;
  postalCode: string;
  city: string;
  country: string; // ISO-2
  vatId?: string;
  email?: string;
  phone?: string;
  contactName?: string;
  leitwegId?: string;
}

export interface Seller extends Party {
  taxNumber?: string; // Steuernummer
  iban?: string;
  bic?: string;
}

export interface DraftLine {
  position: number;
  sku?: string;
  description: string;
  quantity: number;
  unitNetCents: number; // yuvarlanmış; XML'de net/adet tam hesaplanır
  netCents: number;
  taxRateBp: number;
  taxCents: number;
}

/** Bellekte yaşar; DB'ye hiç DRAFT yazılmaz, fatura doğrudan ISSUED olarak eklenir. */
export interface InvoiceDraft {
  kind: "INVOICE" | "CREDIT_NOTE";
  currency: string;
  taxScheme: TaxScheme;
  lines: DraftLine[];
  netCents: number; // CREDIT_NOTE'ta negatif saklanır; XML'de mutlak değer + TypeCode 381
  taxCents: number;
  grossCents: number;
  paidCents: number;
  issueDate: Date;
  deliveryDate: Date;
  dueDate: Date;
  seller: Seller;
  buyer: Party;
  buyerReference: string;
  orderNumber?: string;
  correctsNumber?: string;
  reason?: string;
  /** Yabancı para faturası: kur ve EUR karşılıkları (KDV EUR olarak da bildirilir, BT-6/BT-111; defter EUR). */
  fx?: { rate: number; rateDate: Date; taxCentsEur: number; grossCentsEur: number };
  isAdvance?: boolean; // Anzahlungsrechnung (XML TypeCode 386)
  precedingInvoices?: { number: string; date: Date }[]; // Schlussrechnung: düşülen avans faturaları
}

export type EInvoiceFormat = "NONE" | "ZUGFERD" | "XRECHNUNG";

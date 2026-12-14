import { XMLParser } from "fast-xml-parser";
import { decimalToCents } from "../../invoicing/decimal";
import type { ExtractedDoc, TaxGroup } from "./types";

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => ["ApplicableTradeTax", "SpecifiedTaxRegistration", "TaxTotal", "TaxSubtotal", "PartyTaxScheme"].includes(name),
});

type N = any;
const txt = (v: N): string | undefined => (v == null ? undefined : typeof v === "object" ? (v["#text"] as string | undefined) : String(v));
const cents = (v: N) => decimalToCents(txt(v) ?? "0");
const arr = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isoDate = (s?: string) => {
  if (!s) return undefined;
  const t = s.trim();
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`; // CII format 102
  return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : undefined;
};

export function isXml(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 200)).toString("utf8").trimStart();
  return head.startsWith("<?xml") || head.startsWith("<");
}

/** Deterministik: ZUGFeRD/XRechnung (CII) veya UBL. Eşleşmezse null → çağıran AI/manuel yola düşer. */
export function parseStructuredInvoice(xml: string): ExtractedDoc | null {
  let j: N;
  try { j = parser.parse(xml); } catch { return null; }
  if (j.CrossIndustryInvoice) return parseCii(j.CrossIndustryInvoice);
  if (j.Invoice) return parseUbl(j.Invoice, "invoice");
  if (j.CreditNote) return parseUbl(j.CreditNote, "credit_note");
  return null;
}

function parseCii(r: N): ExtractedDoc | null {
  const tx = r.SupplyChainTradeTransaction;
  const set = tx?.ApplicableHeaderTradeSettlement;
  const sum = set?.SpecifiedTradeSettlementHeaderMonetarySummation;
  const seller = tx?.ApplicableHeaderTradeAgreement?.SellerTradeParty;
  if (!sum || !seller) return null;
  const regs = arr<N>(seller.SpecifiedTaxRegistration);
  const va = regs.find((x) => x.ID?.["@_schemeID"] === "VA");
  const groups: TaxGroup[] = arr<N>(set.ApplicableTradeTax).map((t) => ({
    rateBp: cents(t.RateApplicablePercent), netCents: cents(t.BasisAmount), taxCents: cents(t.CalculatedAmount),
  }));
  return {
    documentType: txt(r.ExchangedDocument?.TypeCode) === "381" ? "credit_note" : "invoice",
    supplierName: txt(seller.Name) ?? "",
    supplierVatId: txt(va?.ID),
    docNumber: txt(r.ExchangedDocument?.ID),
    docDate: isoDate(txt(r.ExchangedDocument?.IssueDateTime?.DateTimeString)),
    currency: txt(set.InvoiceCurrencyCode),
    netCents: cents(sum.TaxBasisTotalAmount), taxCents: cents(sum.TaxTotalAmount), grossCents: cents(sum.GrandTotalAmount),
    taxGroups: groups,
    iban: txt(set.SpecifiedTradeSettlementPaymentMeans?.PayeePartyCreditorFinancialAccount?.IBANID),
    confidence: 1, method: "cii-xml",
  };
}

function parseUbl(r: N, type: "invoice" | "credit_note"): ExtractedDoc | null {
  const party = r.AccountingSupplierParty?.Party;
  const mon = r.LegalMonetaryTotal;
  if (!party || !mon) return null;
  const totals = arr<N>(r.TaxTotal);
  const taxCents = totals.length ? cents(totals[0].TaxAmount) : 0;
  const groups: TaxGroup[] = totals.flatMap((t) =>
    arr<N>(t.TaxSubtotal).map((s) => ({
      rateBp: cents(s.TaxCategory?.Percent), netCents: cents(s.TaxableAmount), taxCents: cents(s.TaxAmount),
    })),
  );
  const vat = arr<N>(party.PartyTaxScheme).find((x) => txt(x.TaxScheme?.ID) === "VAT");
  return {
    documentType: type,
    supplierName: txt(party.PartyLegalEntity?.RegistrationName) ?? txt(party.PartyName?.Name) ?? "",
    supplierVatId: txt(vat?.CompanyID),
    docNumber: txt(r.ID), docDate: isoDate(txt(r.IssueDate)), currency: txt(r.DocumentCurrencyCode),
    netCents: cents(mon.TaxExclusiveAmount), taxCents, grossCents: cents(mon.TaxInclusiveAmount ?? mon.PayableAmount),
    taxGroups: groups, iban: txt(r.PaymentMeans?.PayeeFinancialAccount?.ID),
    confidence: 1, method: "ubl-xml",
  };
}

import { AppError } from "../core/errors";
import type { InvoiceDraft, Party } from "./types";
import type { TaxScheme } from "./tax";
import { centsToDecimal, unitPriceDecimal, yyyymmdd } from "./format";

/**
 * UN/CEFACT CII (EN 16931). ZUGFeRD 2.x EN16931 profili ve XRechnung 3.0 (CII) aynı gövdeyi kullanır;
 * fark yalnızca GuidelineSpecifiedDocumentContextParameter ve XRechnung'a özgü zorunlu alanlardır (BR-DE-*).
 * Eleman SIRASI şemaya göre sabittir; değiştirme.
 * TODO(sor): Çıktıyı KoSIT validator ile doğrula (CI adımı) — bkz. docs.
 */
export type CiiProfile = "XRECHNUNG" | "ZUGFERD";

const GUIDELINE: Record<CiiProfile, string> = {
  XRECHNUNG: "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
  ZUGFERD: "urn:cen.eu:en16931:2017",
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const t = (name: string, content: string, attrs = "") => `<${name}${attrs ? " " + attrs : ""}>${content}</${name}>`;
const opt = (name: string, v: string | undefined) => (v ? t(name, esc(v)) : "");

interface Cat { code: "S" | "Z" | "E" | "K" | "G"; rateBp: number; reason?: string; reasonCode?: string }

/** Rejim → EN16931 KDV kategorisi. REVERSE_CHARGE burada AB içi B2B MAL teslimidir (K); hizmetlerde AE olur (TODO). */
function category(scheme: TaxScheme, rateBp: number): Cat {
  switch (scheme) {
    case "REVERSE_CHARGE":
      return { code: "K", rateBp: 0, reason: "Steuerfreie innergemeinschaftliche Lieferung", reasonCode: "vatex-eu-ic" };
    case "EXPORT_ZERO":
      return { code: "G", rateBp: 0, reason: "Steuerfreie Ausfuhrlieferung", reasonCode: "vatex-eu-g" };
    case "EXEMPT":
      return { code: "E", rateBp: 0, reason: "Kein Ausweis von Umsatzsteuer, da Kleinunternehmer gemäß § 19 UStG" };
    default:
      return rateBp > 0 ? { code: "S", rateBp } : { code: "Z", rateBp: 0 };
  }
}

export const exemptionText = (scheme: TaxScheme) => category(scheme, 0).reason;

const rate = (bp: number) => centsToDecimal(bp); // 1900 → "19.00"

function address(p: Party) {
  return t(
    "ram:PostalTradeAddress",
    t("ram:PostcodeCode", esc(p.postalCode)) + t("ram:LineOne", esc(p.line1)) + t("ram:CityName", esc(p.city)) + t("ram:CountryID", esc(p.country)),
  );
}

export function buildCiiXml(d: InvoiceDraft, number: string, profile: CiiProfile): string {
  const credit = d.kind === "CREDIT_NOTE";
  const A = Math.abs;
  const s = d.seller;
  const b = d.buyer;

  if (!s.vatId && !s.taxNumber) throw new AppError("xml_seller_ids");
  if ((d.taxScheme === "REVERSE_CHARGE" || d.taxScheme === "EXPORT_ZERO") && !s.vatId)
    throw new AppError("xml_seller_vat");
  if (d.taxScheme === "REVERSE_CHARGE" && !b.vatId) throw new AppError("xml_buyer_vat");
  if (profile === "XRECHNUNG") {
    if (!s.contactName || !s.phone || !s.email) throw new AppError("xml_contact");
    if (!s.iban) throw new AppError("xml_iban");
    if (!d.buyerReference) throw new AppError("xml_buyer_ref");
  }

  // Satır başına kategori + vergi dökümü (kategori, oran) gruplarına göre
  const groups = new Map<string, { cat: Cat; basis: number; tax: number }>();
  const lineXml = d.lines
    .map((l) => {
      const cat = category(d.taxScheme, l.taxRateBp);
      const k = `${cat.code}|${cat.rateBp}`;
      const g = groups.get(k) ?? { cat, basis: 0, tax: 0 };
      g.basis += A(l.netCents);
      groups.set(k, g);
      return t(
        "ram:IncludedSupplyChainTradeLineItem",
        t("ram:AssociatedDocumentLineDocument", t("ram:LineID", String(l.position))) +
          t("ram:SpecifiedTradeProduct", opt("ram:SellerAssignedID", l.sku) + t("ram:Name", esc(l.description))) +
          t("ram:SpecifiedLineTradeAgreement", t("ram:NetPriceProductTradePrice", t("ram:ChargeAmount", unitPriceDecimal(l.netCents, l.quantity)))) +
          t("ram:SpecifiedLineTradeDelivery", t("ram:BilledQuantity", String(A(l.quantity)), 'unitCode="C62"')) +
          t(
            "ram:SpecifiedLineTradeSettlement",
            t("ram:ApplicableTradeTax", t("ram:TypeCode", "VAT") + t("ram:CategoryCode", cat.code) + t("ram:RateApplicablePercent", rate(cat.rateBp))) +
              t("ram:SpecifiedTradeSettlementLineMonetarySummation", t("ram:LineTotalAmount", centsToDecimal(A(l.netCents)))),
          ),
      );
    })
    .join("");

  // BR-CO-17: kategori KDV'si = round(matrah × oran); toplamlar bu gruplardan türetilir
  for (const g of groups.values()) g.tax = Math.round((g.basis * g.cat.rateBp) / 10000);
  const net = A(d.netCents);
  const tax = [...groups.values()].reduce((sum, g) => sum + g.tax, 0);
  const gross = net + tax;
  const prepaid = A(d.paidCents);
  const due = gross - prepaid;
  const cur = esc(d.currency);

  const taxXml = [...groups.values()]
    .map(({ cat, basis, tax: tx }) =>
      t(
        "ram:ApplicableTradeTax",
        t("ram:CalculatedAmount", centsToDecimal(tx)) +
          t("ram:TypeCode", "VAT") +
          opt("ram:ExemptionReason", cat.reason) +
          t("ram:BasisAmount", centsToDecimal(basis)) +
          t("ram:CategoryCode", cat.code) +
          opt("ram:ExemptionReasonCode", cat.reasonCode) +
          t("ram:RateApplicablePercent", rate(cat.rateBp)),
      ),
    )
    .join("");

  const sellerContact =
    s.contactName || s.phone || s.email
      ? t(
          "ram:DefinedTradeContact",
          opt("ram:PersonName", s.contactName) +
            (s.phone ? t("ram:TelephoneUniversalCommunication", t("ram:CompleteNumber", esc(s.phone))) : "") +
            (s.email ? t("ram:EmailURIUniversalCommunication", t("ram:URIID", esc(s.email))) : ""),
        )
      : "";

  const sellerXml = t(
    "ram:SellerTradeParty",
    t("ram:Name", esc(s.name)) +
      sellerContact +
      address(s) +
      (s.email ? t("ram:URIUniversalCommunication", t("ram:URIID", esc(s.email), 'schemeID="EM"')) : "") +
      (s.vatId ? t("ram:SpecifiedTaxRegistration", t("ram:ID", esc(s.vatId), 'schemeID="VA"')) : "") +
      (s.taxNumber ? t("ram:SpecifiedTaxRegistration", t("ram:ID", esc(s.taxNumber), 'schemeID="FC"')) : ""),
  );

  const buyerXml = t(
    "ram:BuyerTradeParty",
    t("ram:Name", esc(b.company || b.name)) +
      address(b) +
      (b.email ? t("ram:URIUniversalCommunication", t("ram:URIID", esc(b.email), 'schemeID="EM"')) : "") +
      (b.vatId ? t("ram:SpecifiedTaxRegistration", t("ram:ID", esc(b.vatId), 'schemeID="VA"')) : ""),
  );

  const ctx =
    t(
      "rsm:ExchangedDocumentContext",
      (profile === "XRECHNUNG" ? t("ram:BusinessProcessSpecifiedDocumentContextParameter", t("ram:ID", "urn:fdc:peppol.eu:2017:poid:3.1")) : "") +
        t("ram:GuidelineSpecifiedDocumentContextParameter", t("ram:ID", GUIDELINE[profile])),
    );

  const header = t(
    "rsm:ExchangedDocument",
    t("ram:ID", esc(number)) +
      t("ram:TypeCode", credit ? "381" : d.isAdvance ? "386" : "380") +
      t("ram:IssueDateTime", t("udt:DateTimeString", yyyymmdd(d.issueDate), 'format="102"')),
  );

  const settlement = t(
    "ram:ApplicableHeaderTradeSettlement",
    opt("ram:PaymentReference", number) +
      (d.fx ? t("ram:TaxCurrencyCode", "EUR") : "") +
      t("ram:InvoiceCurrencyCode", cur) +
      (s.iban
        ? t(
            "ram:SpecifiedTradeSettlementPaymentMeans",
            t("ram:TypeCode", "58") +
              t("ram:PayeePartyCreditorFinancialAccount", t("ram:IBANID", esc(s.iban.replace(/\s/g, "")))) +
              (s.bic ? t("ram:PayeeSpecifiedCreditorFinancialInstitution", t("ram:BICID", esc(s.bic))) : ""),
          )
        : "") +
      taxXml +
      (due > 0
        ? t(
            "ram:SpecifiedTradePaymentTerms",
            t("ram:DueDateDateTime", t("udt:DateTimeString", yyyymmdd(d.dueDate), 'format="102"')),
          )
        : "") +
      t(
        "ram:SpecifiedTradeSettlementHeaderMonetarySummation",
        t("ram:LineTotalAmount", centsToDecimal(net)) +
          t("ram:TaxBasisTotalAmount", centsToDecimal(net)) +
          t("ram:TaxTotalAmount", centsToDecimal(tax), `currencyID="${cur}"`) +
          (d.fx ? t("ram:TaxTotalAmount", centsToDecimal(A(d.fx.taxCentsEur)), `currencyID="EUR"`) : "") +
          t("ram:GrandTotalAmount", centsToDecimal(gross)) +
          (prepaid > 0 ? t("ram:TotalPrepaidAmount", centsToDecimal(prepaid)) : "") +
          t("ram:DuePayableAmount", centsToDecimal(due)),
      ) +
      (credit && d.correctsNumber ? t("ram:InvoiceReferencedDocument", t("ram:IssuerAssignedID", esc(d.correctsNumber))) : "") +
      (d.precedingInvoices ?? []).map((p) => t("ram:InvoiceReferencedDocument", t("ram:IssuerAssignedID", esc(p.number)) + t("ram:FormattedIssueDateTime", t("qdt:DateTimeString", yyyymmdd(p.date), 'format="102"')))).join(""),
  );

  const txn = t(
    "rsm:SupplyChainTradeTransaction",
    lineXml +
      t("ram:ApplicableHeaderTradeAgreement", opt("ram:BuyerReference", d.buyerReference) + sellerXml + buyerXml) +
      t("ram:ApplicableHeaderTradeDelivery", t("ram:ActualDeliverySupplyChainEvent", t("ram:OccurrenceDateTime", t("udt:DateTimeString", yyyymmdd(d.deliveryDate), 'format="102"')))) +
      settlement,
  );

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" ` +
    `xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" ` +
    `xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" ` +
    `xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100">` +
    ctx + header + txn +
    `</rsm:CrossIndustryInvoice>\n`
  );
}

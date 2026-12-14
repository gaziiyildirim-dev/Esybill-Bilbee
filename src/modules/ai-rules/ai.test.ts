import { describe, expect, it } from "vitest";
import type { Llm } from "../core/llm";
import { parseRuleText } from "./parse-rule";
import { describeRule, evaluate } from "./evaluate";
import { makeT } from "../../i18n/translate";
import { extractInbound, validateExtraction } from "../accounting/inbound/extract";
import { parseStructuredInvoice } from "../accounting/inbound/xml-parse";
import { parseAmazonSettlement, parseLocaleAmount } from "../accounting/settlement/parse";
import { reconcile } from "../accounting/settlement/reconcile";
import { buildInvoiceDraft } from "../invoicing/builder";
import { buildCiiXml } from "../invoicing/xml-cii";
import { inputTaxKey } from "../accounting/accounts";

const mockLlm = (out: unknown): Llm => ({ generate: async () => out as never });
const failingLlm: Llm = { generate: async () => { throw new Error("API down"); } };

describe("doğal dil kural çevirisi", () => {
  const good = {
    supported: true, name: "Almanya 75€ üzeri",
    definition: {
      trigger: "order.created",
      conditions: [{ field: "shippingCountry", op: "eq", value: "DE" }, { field: "totalCents", op: "gt", value: 7500 }],
      actions: [{ type: "set_free_shipping" }, { type: "create_label", carrier: "DHL" }, { type: "issue_invoice", format: "ZUGFERD" }, { type: "email_invoice_to_customer" }],
    },
    assumptions: ["'75 € üzeri' kesin büyüktür (>) olarak yorumlandı"],
  };
  it("geçerli çıktıyı kabul eder ve Türkçe özet üretir", async () => {
    const r = await parseRuleText("Almanya içi 75 € üzeri siparişlerde kargoyu ücretsiz yap, DHL etiketi oluştur, ZUGFeRD faturasını e-postayla gönder", mockLlm(good));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = describeRule(r.definition, makeT("tr"), "tr");
    expect(text).toContain("75,00");
    expect(text).toContain("DHL etiketi oluştur");
    expect(describeRule(r.definition, makeT("en"), "en")).toContain("Create DHL label");
  });
  it("şemada olmayan eylemi reddeder (AI uydurmasına karşı)", async () => {
    const bad = { ...good, definition: { ...good.definition, actions: [{ type: "delete_all_orders" }] } };
    const r = await parseRuleText("her siparişi sil lütfen şimdi", mockLlm(bad));
    expect(r.ok).toBe(false);
  });
  it("desteklenmeyen isteği nedeniyle birlikte döner", async () => {
    const r = await parseRuleText("Müşteriye doğum günü hediyesi gönder", mockLlm({ supported: false, unsupportedReason: "Böyle bir eylem yok", assumptions: [] }));
    expect(r).toEqual({ ok: false, reason: "Böyle bir eylem yok" });
  });
  it("çok kısa / çok uzun girdiyi LLM'e göndermeden reddeder", async () => {
    expect((await parseRuleText("a", failingLlm)).ok).toBe(false);
    expect((await parseRuleText("x".repeat(501), failingLlm)).ok).toBe(false);
  });
  it("değerlendirme: koşullar AND", async () => {
    const r = await parseRuleText("Almanya içi 75 € üzeri siparişler için kural", mockLlm(good));
    if (!r.ok) throw new Error();
    expect(evaluate(r.definition, { shippingCountry: "DE", totalCents: 8000, channel: "SHOPIFY", skus: [] })).toBe(true);
    expect(evaluate(r.definition, { shippingCountry: "DE", totalCents: 7500, channel: "SHOPIFY", skus: [] })).toBe(false);
    expect(evaluate(r.definition, { shippingCountry: "AT", totalCents: 9000, channel: "SHOPIFY", skus: [] })).toBe(false);
  });
});

describe("gelen fatura: deterministik XML", () => {
  const seller = { name: "Lieferant GmbH", line1: "Str 1", postalCode: "80331", city: "München", country: "DE", vatId: "DE111222333", iban: "DE02120300000000202051", contactName: "A", phone: "1", email: "a@l.de" };
  const buyer = { name: "Käufer", company: "Käufer GmbH", line1: "X 2", postalCode: "10115", city: "Berlin", country: "DE", vatId: "DE999888777" };
  const d = buildInvoiceDraft({
    order: { orderNumber: "B-1", currency: "EUR", shippingCents: 499, placedAt: new Date("2026-11-20"), items: [{ sku: "A", name: "Karton", quantity: 3, unitPriceCents: 1190, taxRateBp: 1900 }, { sku: "B", name: "Buch", quantity: 1, unitPriceCents: 2140, taxRateBp: 700 }] },
    scheme: "STANDARD", seller, buyer, issueDate: new Date("2026-11-25"), paymentTermsDays: 14, paid: false,
  });
  it("kendi ürettiğimiz XRechnung'u geri okur (gidiş-dönüş) ve doğrulamayı geçer", () => {
    const xml = buildCiiXml(d, "RE-2026-00042", "XRECHNUNG");
    const p = parseStructuredInvoice(xml)!;
    expect(p).toMatchObject({ supplierName: "Lieferant GmbH", supplierVatId: "DE111222333", docNumber: "RE-2026-00042", docDate: "2026-11-25", currency: "EUR", method: "cii-xml", documentType: "invoice" });
    expect(p.netCents).toBe(d.netCents);
    expect(p.taxCents).toBe(d.taxCents);
    expect(p.grossCents).toBe(d.grossCents);
    expect(p.taxGroups.map((g) => g.rateBp).sort((a, b) => a - b)).toEqual([700, 1900]);
    expect(validateExtraction(p, new Date("2026-12-02"))).toEqual([]);
    expect(p.iban).toBe("DE02120300000000202051");
  });
  it("PDF olmayan XML'i AI'ya göndermeden okur", async () => {
    const xml = buildCiiXml(d, "RE-2026-00042", "XRECHNUNG");
    const r = await extractInbound({ bytes: Buffer.from(xml), mime: "application/xml" }, failingLlm, new Date("2026-12-02"));
    expect(r.status).toBe("PARSED");
  });
  it("UBL faturayı okur", () => {
    const ubl = `<?xml version="1.0"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
      <cbc:ID>U-7</cbc:ID><cbc:IssueDate>2026-11-30</cbc:IssueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
      <cac:AccountingSupplierParty><cac:Party><cac:PartyTaxScheme><cbc:CompanyID>DE123</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>UBL Lieferant</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
      <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxCategory><cbc:Percent>19</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
      <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount currencyID="EUR">100.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">119.00</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal></Invoice>`;
    const p = parseStructuredInvoice(ubl)!;
    expect(p).toMatchObject({ supplierName: "UBL Lieferant", supplierVatId: "DE123", docNumber: "U-7", netCents: 10000, taxCents: 1900, grossCents: 11900, method: "ubl-xml" });
    expect(p.taxGroups).toEqual([{ rateBp: 1900, netCents: 10000, taxCents: 1900 }]);
  });
});

describe("gelen fatura: AI yolu ve doğrulama", () => {
  const ai = (over: object = {}) => ({
    documentType: "invoice", supplierName: "Pack AG", supplierVatId: "DE 123 456 789", docNumber: "4711", docDate: "2026-11-28", currency: "EUR",
    netAmount: "100.00", taxAmount: "19.00", grossAmount: "119.00", taxGroups: [{ ratePercent: "19", netAmount: "100.00", taxAmount: "19.00" }],
    iban: null, expenseCategory: "Verpackungsmaterial", confidence: 0.95, ...over,
  });
  const pdf = { bytes: new Uint8Array([37, 80, 68, 70]), mime: "application/pdf" };
  const now = new Date("2026-12-02");

  it("tutarlı AI çıktısı PARSED olur", async () => {
    const r = await extractInbound(pdf, mockLlm(ai()), now);
    expect(r.status).toBe("PARSED");
    expect(r.doc).toMatchObject({ supplierVatId: "DE123456789", grossCents: 11900, method: "ai" });
  });
  it("rakamlar tutmuyorsa AI emin olsa bile NEEDS_REVIEW", async () => {
    const r = await extractInbound(pdf, mockLlm(ai({ grossAmount: "120.00", confidence: 0.99 })), now);
    expect(r.status).toBe("NEEDS_REVIEW");
    expect(r.reasons.join()).toMatch(/sum_mismatch/);
  });
  it("düşük güven / gelecek tarih / eksik alan → NEEDS_REVIEW", async () => {
    expect((await extractInbound(pdf, mockLlm(ai({ confidence: 0.5 })), now)).status).toBe("NEEDS_REVIEW");
    expect((await extractInbound(pdf, mockLlm(ai({ docDate: "2027-05-01" })), now)).reasons.join()).toMatch(/date_future/);
    expect((await extractInbound(pdf, mockLlm(ai({ docNumber: null })), now)).reasons.join()).toMatch(/no_number/);
  });
  it("API hatası ve desteklenmeyen tür sessizce yutulmaz", async () => {
    expect((await extractInbound(pdf, failingLlm, now)).reasons[0]).toMatch(/^read_error/);
    expect((await extractInbound({ bytes: new Uint8Array(), mime: "application/zip" }, failingLlm, now)).status).toBe("NEEDS_REVIEW");
  });
  it("saçma tutar dizesi çökertmez", async () => {
    const r = await extractInbound(pdf, mockLlm(ai({ netAmount: "yüz euro" })), now);
    expect(r.status).toBe("NEEDS_REVIEW");
  });
  it("Vorsteuer BU anahtarı: bilinmeyen oran tahmin edilmez", () => {
    expect(inputTaxKey(1900, null)).toBe("9");
    expect(inputTaxKey(0, null)).toBeNull();
    expect(() => inputTaxKey(2000, null)).toThrow(/bu_missing/);
    expect(inputTaxKey(2000, { BU_2000: "99" })).toBe("99");
  });
});

describe("Amazon settlement", () => {
  const H = ["settlement-id", "settlement-start-date", "settlement-end-date", "deposit-date", "total-amount", "currency", "transaction-type", "order-id", "amount-type", "amount-description", "amount", "posted-date", "sku"].join("\t");
  const row = (o: Record<string, string>) => H.split("\t").map((h) => o[h] ?? "").join("\t");
  const tsv = [
    H,
    row({ "settlement-id": "S1", "settlement-start-date": "2026-11-01 00:00:00 UTC", "settlement-end-date": "2026-11-15 00:00:00 UTC", "deposit-date": "2026-11-17 00:00:00 UTC", "total-amount": "84,52", currency: "EUR" }),
    row({ "transaction-type": "Order", "order-id": "028-1", "amount-type": "ItemPrice", "amount-description": "Principal", amount: "100,00", "posted-date": "2026-11-03", sku: "A" }),
    row({ "transaction-type": "Order", "order-id": "028-1", "amount-type": "ItemFees", "amount-description": "Commission", amount: "-15,00", "posted-date": "2026-11-03", sku: "A" }),
    row({ "transaction-type": "Order", "order-id": "999-9", "amount-type": "ItemPrice", "amount-description": "Principal", amount: "10,00", "posted-date": "2026-11-04" }),
    row({ "transaction-type": "other-transaction", amount: "-10,48", "amount-type": "other-transaction", "amount-description": "Storage Fee" }),
  ].join("\n");

  it("tutar biçimleri", () => {
    expect(parseLocaleAmount("1.234,56")).toBe(123456);
    expect(parseLocaleAmount("1,234.56")).toBe(123456);
    expect(parseLocaleAmount("-12,34")).toBe(-1234);
    expect(parseLocaleAmount("12.34")).toBe(1234);
    expect(parseLocaleAmount("1.234")).toBe(123400);
    expect(parseLocaleAmount("")).toBe(0);
  });
  it("ayrıştırır, bütünlüğü ve mutabakatı hesaplar", () => {
    const s = parseAmazonSettlement(tsv);
    expect(s).toMatchObject({ settlementId: "S1", totalCents: 8452, currency: "EUR" });
    expect(s.lines.map((l) => l.kind)).toEqual(["sale", "fee", "sale", "other"]);
    const rep = reconcile(s, [{ id: "o1", externalId: "028-1", totalCents: 10000, shippingCostCents: 450 }]);
    expect(rep.integrityOk).toBe(true);
    expect(rep.unmatchedOrderIds).toEqual(["999-9"]);
    expect(rep.nonOrderCents).toBe(-1048);
    const o = rep.orders.find((x) => x.orderId === "028-1")!;
    expect(o).toMatchObject({ salesCents: 10000, feesCents: -1500, payoutCents: 8500, profitCents: 8050, totalDiffCents: 0 });
    expect(rep.mismatches).toHaveLength(0);
  });
  it("tutar farkını ve bozuk toplamı işaretler", () => {
    const s = parseAmazonSettlement(tsv.replace("84,52", "90,00"));
    const rep = reconcile(s, [{ id: "o1", externalId: "028-1", totalCents: 9000 }]);
    expect(rep.integrityOk).toBe(false);
    expect(rep.integrityDiffCents).toBe(548);
    expect(rep.mismatches[0]!.totalDiffCents).toBe(1000);
  });
  it("eksik başlıkta açık hata verir", () => {
    expect(() => parseAmazonSettlement("a\tb\n1\t2")).toThrow(/settlement_headers/);
  });
});

import iconv from "iconv-lite";
import { describe, expect, it } from "vitest";
import { buildInvoiceDraft, buildLines } from "./builder";
import { chooseFormat } from "./choose-format";
import { buildCiiXml } from "./xml-cii";
import { renderInvoicePdf } from "./pdf";
import { centsToDecimal, formatEur, formatNumber, unitPriceDecimal } from "./format";
import { revenueAccount } from "../accounting/accounts";
import { buildDatevCsv } from "../accounting/datev";
import type { Party, Seller } from "./types";

const seller: Seller = {
  name: "Shop GmbH", line1: "Weg 1", postalCode: "10115", city: "Berlin", country: "DE",
  vatId: "DE123456789", iban: "DE02120300000000202051", bic: "BYLADEM1001",
  contactName: "Erika Muster", phone: "+49301234567", email: "info@shop.de",
};
const buyer: Party = { name: "Max Muster", company: "Muster AG", line1: "Hauptstr. 1", postalCode: "50667", city: "Köln", country: "DE", vatId: "DE987654321" };
const order = {
  orderNumber: "SHO-1001", currency: "EUR", shippingCents: 499, placedAt: new Date("2026-12-01T10:00:00Z"),
  items: [{ sku: "SKU-1", name: "Tasse & Becher", quantity: 2, unitPriceCents: 2399, taxRateBp: 1900 }],
};
const issueDate = new Date("2026-12-02T00:00:00Z");
const mk = (scheme: any, b: Party = buyer, paid = false) =>
  buildInvoiceDraft({ order, scheme, seller, buyer: b, issueDate, paymentTermsDays: 14, paid });

describe("format", () => {
  it("tutar biçimleri", () => {
    expect(centsToDecimal(-1999)).toBe("-19.99");
    expect(unitPriceDecimal(1000, 3)).toBe("3.3333");
    expect(unitPriceDecimal(1000, 1)).toBe("10.00");
    expect(formatEur(123456)).toBe("1.234,56 €");
    expect(formatNumber("RE-", 2026, 7)).toBe("RE-2026-00007");
  });
});

describe("fatura satırları", () => {
  it("STANDARD: brüt müşterinin ödediğiyle uyumlu", () => {
    const d = mk("STANDARD");
    expect(d.grossCents).toBe(2 * 2399 + 499);
    expect(d.netCents + d.taxCents).toBe(d.grossCents);
    expect(d.lines[0]).toMatchObject({ netCents: 4032, taxCents: 766, taxRateBp: 1900 });
  });
  it("sıfır rejimde KDV 0, net = brüt − kanal KDV'si", () => {
    for (const s of ["REVERSE_CHARGE", "EXPORT_ZERO"]) {
      const d = mk(s);
      expect(d.taxCents).toBe(0);
      expect(d.lines.every((l) => l.taxRateBp === 0)).toBe(true);
      expect(d.grossCents).toBe(d.netCents);
    }
  });
  it("kargo satırı eklenir", () => expect(buildLines(order, "STANDARD").at(-1)!.description).toBe("Versandkosten"));
  it("ödenmiş sipariş: paidCents = brüt", () => expect(mk("STANDARD", buyer, true).paidCents).toBe(mk("STANDARD").grossCents));
});

describe("BR-CO-17 tutarlılığı", () => {
  it("rastgele siparişlerde KDV = round(matrah×oran), toplam = net + KDV, brüt sapması ≤ 3 cent", () => {
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    for (let k = 0; k < 300; k++) {
      const o = {
        ...order,
        shippingCents: rnd(1500),
        items: Array.from({ length: 1 + rnd(5) }, (_, i) => ({ sku: `S${i}`, name: "x", quantity: 1 + rnd(7), unitPriceCents: 99 + rnd(9000), taxRateBp: rnd(2) ? 1900 : 700 })),
      };
      const d = buildInvoiceDraft({ order: o, scheme: "STANDARD", seller, buyer, issueDate, paymentTermsDays: 14, paid: false });
      const byRate = new Map<number, number>();
      d.lines.forEach((l) => byRate.set(l.taxRateBp, (byRate.get(l.taxRateBp) ?? 0) + l.netCents));
      const expTax = [...byRate].reduce((s, [r, b]) => s + Math.round((b * r) / 10000), 0);
      expect(d.taxCents).toBe(expTax);
      expect(d.grossCents).toBe(d.netCents + d.taxCents);
      const paid = o.items.reduce((s, i) => s + i.quantity * i.unitPriceCents, 0) + o.shippingCents;
      expect(Math.abs(d.grossCents - paid)).toBeLessThanOrEqual(3);
      const x = buildCiiXml(d, "RE-1", "ZUGFERD");
      expect(x).toContain(`<ram:TaxTotalAmount currencyID="EUR">${centsToDecimal(d.taxCents)}</ram:TaxTotalAmount>`);
    }
  });
});

describe("CII XML", () => {
  it("XRechnung: temel yapı, toplamlar, kaçışlar", () => {
    const x = buildCiiXml(mk("STANDARD"), "RE-2026-00001", "XRECHNUNG");
    expect(x).toContain("xrechnung_3.0");
    expect(x).toContain("<ram:TypeCode>380</ram:TypeCode>");
    expect(x).toContain("Tasse &amp; Becher");
    expect(x).toContain("<ram:CategoryCode>S</ram:CategoryCode>");
    expect(x).toContain("<ram:GrandTotalAmount>");
    expect(x).toContain('schemeID="VA"');
    // toplam tutarlılığı
    const d = mk("STANDARD");
    expect(x).toContain(`<ram:DuePayableAmount>${centsToDecimal(d.grossCents)}</ram:DuePayableAmount>`);
  });
  it("ZUGFeRD profili EN16931 kılavuz kimliği kullanır", () => {
    const x = buildCiiXml(mk("STANDARD"), "RE-2026-00001", "ZUGFERD");
    expect(x).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
    expect(x).not.toContain("xrechnung");
  });
  it("AB içi B2B: K kategorisi + muafiyet sebebi, alıcı USt-IdNr zorunlu", () => {
    const b = { ...buyer, country: "FR", vatId: "FR12345678901" };
    const x = buildCiiXml(mk("REVERSE_CHARGE", b), "RE-1", "ZUGFERD");
    expect(x).toContain("<ram:CategoryCode>K</ram:CategoryCode>");
    expect(x).toContain("vatex-eu-ic");
    expect(() => buildCiiXml(mk("REVERSE_CHARGE", { ...b, vatId: undefined }), "RE-1", "ZUGFERD")).toThrow(/xml_buyer_vat/);
  });
  it("ihracat G, Kleinunternehmer E", () => {
    expect(buildCiiXml(mk("EXPORT_ZERO", { ...buyer, country: "CH" }), "RE-1", "ZUGFERD")).toContain("<ram:CategoryCode>G</ram:CategoryCode>");
    expect(buildCiiXml(mk("EXEMPT"), "RE-1", "ZUGFERD")).toContain("§ 19 UStG");
  });
  it("XRechnung zorunlu alanlar eksikse açık hata verir", () => {
    const d = mk("STANDARD");
    expect(() => buildCiiXml({ ...d, seller: { ...seller, iban: undefined } }, "RE-1", "XRECHNUNG")).toThrow(/xml_iban/);
    expect(() => buildCiiXml({ ...d, seller: { ...seller, contactName: undefined } }, "RE-1", "XRECHNUNG")).toThrow(/xml_contact/);
    expect(() => buildCiiXml({ ...d, seller: { ...seller, vatId: undefined, taxNumber: undefined } }, "RE-1", "ZUGFERD")).toThrow(/xml_seller_ids/);
  });
  it("Gutschrift: 381, pozitif tutarlar, referans", () => {
    const d = mk("STANDARD");
    const cn = {
      ...d, kind: "CREDIT_NOTE" as const, correctsNumber: "RE-2026-00001", netCents: -d.netCents, taxCents: -d.taxCents,
      grossCents: -d.grossCents, paidCents: 0,
      lines: d.lines.map((l) => ({ ...l, quantity: -l.quantity, netCents: -l.netCents, taxCents: -l.taxCents })),
    };
    const x = buildCiiXml(cn, "GS-2026-00001", "ZUGFERD");
    expect(x).toContain("<ram:TypeCode>381</ram:TypeCode>");
    expect(x).not.toMatch(/Amount>-/);
    expect(x).toContain("<ram:IssuerAssignedID>RE-2026-00001</ram:IssuerAssignedID>");
  });
});

describe("format seçimi", () => {
  it("tüketici → NONE, işletme → embedder'a göre", () => {
    expect(chooseFormat({ ...buyer, company: undefined, vatId: undefined }, true)).toBe("NONE");
    expect(chooseFormat(buyer, true)).toBe("ZUGFERD");
    expect(chooseFormat(buyer, false)).toBe("XRECHNUNG");
    expect(chooseFormat({ ...buyer, leitwegId: "04011000-1234512345-35" }, true)).toBe("XRECHNUNG");
  });
});

describe("PDF", () => {
  it("geçerli PDF başlığı üretir", async () => {
    const pdf = await renderInvoicePdf(mk("STANDARD"), "RE-2026-00001");
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
  });
});

describe("hesap eşleme", () => {
  it("SKR03 varsayılanları", () => {
    expect(revenueAccount("SKR03", "STANDARD", 1900, null)).toBe("8400");
    expect(revenueAccount("SKR03", "STANDARD", 700, null)).toBe("8300");
    expect(revenueAccount("SKR03", "REVERSE_CHARGE", 0, null)).toBe("8125");
  });
  it("tanımsızsa tahmin etmez", () => {
    expect(() => revenueAccount("SKR03", "OSS", 2000, null)).toThrow(/account_mapping/);
    expect(() => revenueAccount("SKR04", "STANDARD", 1900, null)).toThrow();
    expect(revenueAccount("SKR03", "OSS", 2000, { OSS: "8338" })).toBe("8338");
  });
});

describe("DATEV CSV", () => {
  const csv = buildDatevCsv(
    [{ amountCents: 119000n, debitCredit: "S", account: "10000", counterAccount: "8400", bookingDate: new Date("2026-12-02T00:00:00Z"), documentRef: "RE-2026-00001", text: 'Rechnung "RE" Müller' }],
    { consultantNo: 29098, clientNo: 55003, fiscalYearStart: new Date("2026-01-01T00:00:00Z"), accountLength: 4, from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-31T00:00:00Z"), chart: "03", now: new Date("2026-12-02T10:11:12.123Z") },
  );
  const lines = iconv.decode(csv, "win1252").split("\r\n");
  it("başlık resmi örnekle aynı alan sayısı ve sırada", () => {
    expect(lines[0]).toBe('"EXTF";700;21;"Buchungsstapel";13;20261202101112123;;"RE";"";"";29098;55003;20260101;4;20261201;20261231;"Buchungsstapel";"SE";1;0;0;"EUR";;"";;;"03";;;"";""');
    expect(lines[0]!.split(";")).toHaveLength(31);
  });
  it("sütun başlığı ve veri satırı", () => {
    expect(lines[1]!.split(";")).toHaveLength(14);
    expect(lines[2]).toBe('1190,00;"S";"EUR";;;;10000;8400;;0212;"RE-2026-00001";;;"Rechnung ""RE"" Müller"');
    expect(lines[2]!.split(";")).toHaveLength(14);
  });
  it("Windows-1252 + CRLF", () => {
    expect(csv.includes(0xfc)).toBe(true); // ü
    expect(iconv.decode(csv, "win1252").endsWith("\r\n")).toBe(true);
  });
});

import { buildPartialCreditLines } from "./storno";
describe("kısmi alacak dekontu", () => {
  const orig = [
    { position: 1, sku: "A", description: "Tasse", quantity: 3, unitNetCents: 1000, taxRateBp: 1900, netCents: 3000, taxCents: 570 },
    { position: 2, sku: "B", description: "Becher", quantity: 3, unitNetCents: 333, taxRateBp: 700, netCents: 1000, taxCents: 70 },
  ];
  it("negatif satırlar, KDV oran-grubu başına", () => {
    const r = buildPartialCreditLines(orig, new Map(), [{ position: 1, quantity: 1 }]);
    expect(r.netCents).toBe(-1000);
    expect(r.taxCents).toBe(-190);
    expect(r.grossCents).toBe(-1190);
    expect(r.lines[0]!.quantity).toBe(-1);
  });
  it("son kalan adet: kalan net tamamen alınır (yuvarlama kayması yok)", () => {
    const a = buildPartialCreditLines(orig, new Map(), [{ position: 2, quantity: 1 }]);
    const b = buildPartialCreditLines(orig, new Map([[2, { quantity: 1, netCents: -a.netCents }]]), [{ position: 2, quantity: 1 }]);
    const c = buildPartialCreditLines(orig, new Map([[2, { quantity: 2, netCents: -a.netCents - b.netCents }]]), [{ position: 2, quantity: 1 }]);
    expect(-(a.netCents + b.netCents + c.netCents)).toBe(1000);
  });
  it("fazla adet / geçersiz / boş reddedilir", () => {
    expect(() => buildPartialCreditLines(orig, new Map(), [{ position: 1, quantity: 4 }])).toThrow(/partial_exceeds/);
    expect(() => buildPartialCreditLines(orig, new Map([[1, { quantity: 3, netCents: 3000 }]]), [{ position: 1, quantity: 1 }])).toThrow(/partial_exceeds/);
    expect(() => buildPartialCreditLines(orig, new Map(), [{ position: 9, quantity: 1 }])).toThrow(/partial_invalid/);
    expect(() => buildPartialCreditLines(orig, new Map(), [{ position: 1, quantity: 0 }])).toThrow(/partial_invalid/);
    expect(() => buildPartialCreditLines(orig, new Map(), [])).toThrow(/partial_empty/);
  });
});

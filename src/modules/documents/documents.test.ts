import { describe, expect, it } from "vitest";
import { buildInvoiceDraft } from "../invoicing/builder";
import { renderDocumentPdf } from "./pdf";
import type { Party, Seller } from "../invoicing/types";

const seller: Seller = { name: "Shop GmbH", line1: "Weg 1", postalCode: "10115", city: "Berlin", country: "DE", vatId: "DE123456789" };
const buyer: Party = { name: "Max Muster", line1: "Hauptstr. 1", postalCode: "50667", city: "Köln", country: "DE" };
const draft = buildInvoiceDraft({
  order: { orderNumber: "S-1", currency: "EUR", shippingCents: 499, placedAt: new Date("2026-12-01"), items: [{ sku: "A", name: "Tasse", quantity: 2, unitPriceCents: 2399, taxRateBp: 1900 }] },
  scheme: "STANDARD", seller, buyer, issueDate: new Date("2026-12-02"), paymentTermsDays: 14, paid: false,
});

describe("iş belgeleri PDF", () => {
  for (const type of ["QUOTE", "ORDER_CONFIRMATION", "DELIVERY_NOTE"] as const)
    for (const lang of ["de", "en"] as const)
      it(`${type}/${lang} geçerli PDF üretir`, async () => {
        const pdf = await renderDocumentPdf({ type, draft, number: "AN-2026-00001", lang, validUntil: new Date("2027-01-01") });
        expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
        expect(pdf.length).toBeGreaterThan(800);
      });
});

import { detectScript } from "./fonts";
import { renderDocumentPdf as renderAll } from "./pdf";
import { renderInvoicePdf } from "../invoicing/pdf";
import { LANGS } from "../../i18n/config";

describe("Unicode PDF", () => {
  it("betik algılama", () => {
    expect(detectScript("Çay şeker Кружка")).toBe("latin");
    expect(detectScript("陶瓷杯")).toBe("cjk");
    expect(detectScript("كوب 12")).toBe("arabic");
  });
  const draft = (name: string, desc: string) => ({ kind: "INVOICE", seller: { name: "Shop GmbH", line1: "Str. 1", postalCode: "10115", city: "Berlin", country: "DE", vatId: "DE1" }, buyer: { name, line1: "x", postalCode: "1", city: "İstanbul", country: "TR" }, issueDate: new Date(), deliveryDate: new Date(), dueDate: new Date(), orderNumber: "A-1", taxScheme: "STANDARD", netCents: 1000, taxCents: 190, grossCents: 1190, paidCents: 0, lines: [{ position: 1, description: desc, quantity: 1, taxRateBp: 1900, netCents: 1000, sku: "S" }] }) as never;
  it("7 dilde belge PDF'i üretir (Türkçe/Kiril/Çince/Arapça içerik)", async () => {
    for (const lang of LANGS) {
      const pdf = await renderAll({ type: "QUOTE", draft: draft("Şule Иван 王 محمد", "Çay Кружка 杯 كوب"), number: "AN-1", lang });
      expect(Buffer.from(pdf.slice(0, 4)).toString()).toBe("%PDF");
    }
  });
  it("fatura PDF'i Latin-1 dışı müşteri adını sorunsuz yazar", async () => {
    const pdf = await renderInvoicePdf(draft("Şule Çağlayan", "Çay"), "RE-1");
    expect(pdf.length).toBeGreaterThan(1000);
  });
});

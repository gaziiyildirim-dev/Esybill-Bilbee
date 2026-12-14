import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const S = { invoices: [] as R[], ledger: [] as R[], audit: [] as R[], next: 1, put: [] as string[] };
  const order: R = {
    id: "o1", tenantId: "t", orderNumber: "SHO-1", currency: "EUR", shippingCents: 0, placedAt: new Date("2026-03-01T10:00:00Z"), paymentStatus: "PENDING", customerId: null, customer: null,
    shippingAddress: { line1: "Weg 1", postalCode: "10115", city: "Berlin", country: "DE", name: "Max" },
    items: [{ sku: "A", name: "A", quantity: 1, unitPriceCents: 11900, taxRateBp: 1900 }, { sku: "B", name: "B", quantity: 1, unitPriceCents: 10700, taxRateBp: 700 }],
  };
  const tenant: R = { id: "t", name: "Shop", legalName: "Shop GmbH", address: { line1: "Weg 1", postalCode: "10115", city: "Berlin" }, country: "DE", vatId: "DE123456789", ossEnabled: false, smallBusiness: false, paymentTermsDays: 14, pdfAccent: null, pdfFooter: null, pdfLogo: null, chartOfAccounts: "SKR03", accountOverrides: null };
  const tx: R = {
    numberSeries: { findFirst: async () => null, upsert: async () => ({}), updateMany: async () => { S.next++; return { count: 1 }; } },
    $queryRaw: async () => [{ prefix: "RE-", nextNumber: S.next }],
    invoice: {
      findMany: async ({ where }: R) => S.invoices.filter((i) => i.orderId === where.orderId && i.kind === where.kind).map((i) => ({ ...i, corrections: S.invoices.filter((c) => c.correctsInvoiceId === i.id).map((c) => ({ grossCents: c.grossCents })) })),
      count: async () => 0,
      create: async ({ data }: R) => { const { lines, ...rest } = data; S.invoices.push({ ...rest, lines: lines.create.map((l: R) => ({ taxRateBp: l.taxRateBp, netCents: l.netCents, taxCents: l.taxCents, ...l })) }); return rest; },
    },
    tenant: { findFirst: async () => tenant },
    ledgerEntry: { create: async ({ data }: R) => { S.ledger.push(data); } },
  };
  const db: R = {
    ...tx, tenant: { findFirst: async () => tenant },
    order: { findFirst: async () => order },
    customer: { updateMany: async () => ({ count: 0 }) },
    invoice: { ...tx.invoice, findFirst: async ({ where }: R) => { const i = S.invoices.find((x) => x.id === where.id); return i ? { ...i } : null; } },
    $transaction: async (f: (t: R) => unknown) => f(tx),
  };
  return { S, db, order };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.S.audit.push(a); } }));
vi.mock("../fx/fx-service", () => ({ rateForOrSync: async () => ({ rate: 1.25, rateDate: new Date("2026-03-09T00:00:00Z"), source: "ECB" }) }));
vi.mock("../webhooks/service", () => ({ emitEvent: async () => undefined }));

import { allocate, buildAdvanceLines, buildDeductionLines } from "./advance";
import { sumLines } from "./builder";
import { buildCiiXml } from "./xml-cii";
import { issueAdvanceInvoice, issueInvoiceForOrder, stornoInvoice } from "./issue";

const deps = { wormStorage: { put: async (k: string) => { H.S.put.push(k); } } as any, now: () => new Date("2026-03-10T09:00:00Z") };
const base = { tenantId: "t", actorId: "u", orderId: "o1", deps };
beforeEach(() => { H.S.invoices = []; H.S.ledger = []; H.S.audit = []; H.S.next = 1; H.S.put = []; });

describe("avans hesapları", () => {
  it("allocate: toplam korunur, en büyük kalan", () => {
    for (const [t, w] of [[100, [1, 1, 1]], [7, [3, 3]], [1, [5, 1, 1]], [0, [1, 2]], [99, [11900, 10700]]] as const) expect(allocate(t, [...w]).reduce((a, b) => a + b, 0)).toBe(t);
    expect(allocate(100, [1, 1, 1]).sort()).toEqual([33, 33, 34]);
  });
  it("karma oranlı sipariş: oran başına ayrı satır; %30 brüt avans ≈ 6780 cent", () => {
    const lines = buildAdvanceLines({ orderNumber: "X", currency: "EUR", shippingCents: 0, placedAt: new Date(), items: [{ sku: "A", name: "A", quantity: 1, unitPriceCents: 11900, taxRateBp: 1900 }, { sku: "B", name: "B", quantity: 1, unitPriceCents: 10700, taxRateBp: 700 }] }, "STANDARD", 6780);
    expect(lines.map((l) => l.taxRateBp)).toEqual([1900, 700]);
    const t = sumLines(lines);
    expect(Math.abs(t.grossCents - 6780)).toBeLessThanOrEqual(2);
    expect(lines[0]!.description).toContain("19 %");
  });
  it("sıfır rejimde tek satır, KDV 0", () => {
    const lines = buildAdvanceLines({ orderNumber: "X", currency: "EUR", shippingCents: 0, placedAt: new Date(), items: [{ sku: "A", name: "A", quantity: 1, unitPriceCents: 10000, taxRateBp: 1900 }] }, "REVERSE_CHARGE", 5000);
    expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ taxRateBp: 0, taxCents: 0, netCents: 5000 });
  });
  it("düşüm satırları avansın net+KDV'sini negatif taşır", () => {
    const d = buildDeductionLines([{ number: "RE-2026-00001", issueDate: new Date("2026-03-02T00:00:00Z"), lines: [{ taxRateBp: 1900, netCents: 1000, taxCents: 190 }] }], 3);
    expect(d[0]).toMatchObject({ position: 3, netCents: -1000, taxCents: -190, unitNetCents: -1000 });
    expect(d[0]!.description).toContain("RE-2026-00001");
  });
});

describe("avans + Schlussrechnung akışı", () => {
  it("avans: isAdvance, ledger S, tutar doğrulaması; aşırı/geçersiz tutar reddedilir", async () => {
    await expect(issueAdvanceInvoice({ ...base, percentBp: 50 })).rejects.toMatchObject({ code: "advance_amount" });
    await expect(issueAdvanceInvoice({ ...base, grossCents: 0 })).rejects.toMatchObject({ code: "advance_amount" });
    await expect(issueAdvanceInvoice({ ...base, grossCents: 22601 })).rejects.toMatchObject({ code: "advance_exceeds" });
    const r = await issueAdvanceInvoice({ ...base, percentBp: 3000 });
    const inv = H.S.invoices[0]!;
    expect(inv).toMatchObject({ isAdvance: true, kind: "INVOICE", number: r.number, paidCents: 0 });
    expect(Math.abs(inv.grossCents - 6780)).toBeLessThanOrEqual(2);
    expect(H.S.ledger.every((l) => l.debitCredit === "S")).toBe(true);
    expect(H.S.ledger.reduce((s, l) => s + Number(l.amountCents), 0)).toBe(inv.grossCents);
    expect(H.S.ledger[0]!.text).toContain("Anzahlungsrechnung");
  });
  it("toplam avanslar sipariş brütünü aşamaz (seri kilidi altında kontrol)", async () => {
    await issueAdvanceInvoice({ ...base, percentBp: 6000 });
    await expect(issueAdvanceInvoice({ ...base, percentBp: 5000 })).rejects.toMatchObject({ code: "advance_exceeds" });
    await issueAdvanceInvoice({ ...base, percentBp: 4000 }); // ≈ kalan
  });
  it("Schlussrechnung avansı düşer: kalan = sipariş − avans; ledger net; ikinci nihai fatura engellenir; avans sonrası yeni avans engellenir", async () => {
    const a = await issueAdvanceInvoice({ ...base, percentBp: 3000 });
    const advGross = H.S.invoices[0]!.grossCents;
    await issueInvoiceForOrder(base);
    const fin = H.S.invoices[1]!;
    expect(fin.isAdvance).toBe(false);
    expect(Math.abs(fin.grossCents - (22600 - advGross))).toBeLessThanOrEqual(3);
    expect(fin.lines.filter((l: any) => l.netCents < 0)).toHaveLength(2);
    expect(fin.lines.some((l: any) => String(l.description).includes(a.number))).toBe(true);
    const ledgerSum = H.S.ledger.filter((l) => l.invoiceId === fin.id).reduce((s, l) => s + (l.debitCredit === "S" ? 1 : -1) * Number(l.amountCents), 0);
    expect(ledgerSum).toBe(fin.grossCents);
    await expect(issueInvoiceForOrder(base)).rejects.toMatchObject({ code: "order_already_invoiced" });
    await expect(issueAdvanceInvoice({ ...base, percentBp: 1000 })).rejects.toMatchObject({ code: "order_already_invoiced" });
  });
  it("avanssız sipariş: normal fatura değişmez (düşüm yok)", async () => {
    await issueInvoiceForOrder(base);
    const inv = H.S.invoices[0]!;
    expect(inv.lines.every((l: any) => l.netCents > 0)).toBe(true);
    expect(inv.grossCents).toBe(22600);
  });
  it("tam iade edilmiş (stornolu) avans düşülmez; kısmen iade edilmişse reddedilir", async () => {
    await issueAdvanceInvoice({ ...base, percentBp: 3000 });
    const adv = H.S.invoices[0]!;
    await stornoInvoice({ tenantId: "t", actorId: "u", invoiceId: adv.id, reason: "iptal", deps });
    await issueInvoiceForOrder(base);
    const fin = H.S.invoices.find((i) => i.kind === "INVOICE" && !i.isAdvance)!;
    expect(fin.grossCents).toBe(22600); expect(fin.lines.every((l: any) => l.netCents > 0)).toBe(true);
    // kısmi iade simülasyonu
    H.S.invoices = [{ ...adv, id: "adv2", number: "RE-X", lines: adv.lines }, { id: "cn", kind: "CREDIT_NOTE", orderId: "o1", correctsInvoiceId: "adv2", grossCents: -100 }];
    await expect(issueInvoiceForOrder(base)).rejects.toMatchObject({ code: "advance_partial_credit" });
  });
});

describe("XML", () => {
  it("avans TypeCode 386; Schlussrechnung avans referanslarını taşır", () => {
    const seller = { name: "S", line1: "x", postalCode: "1", city: "B", country: "DE", vatId: "DE1" };
    const buyer = { name: "B", line1: "x", postalCode: "1", city: "B", country: "DE" };
    const line = { position: 1, description: "d", quantity: 1, unitNetCents: 1000, netCents: 1000, taxRateBp: 1900, taxCents: 190 };
    const d = { kind: "INVOICE" as const, currency: "EUR", taxScheme: "STANDARD" as const, lines: [line], netCents: 1000, taxCents: 190, grossCents: 1190, paidCents: 0, issueDate: new Date("2026-03-10"), deliveryDate: new Date("2026-03-10"), dueDate: new Date("2026-03-24"), seller, buyer, buyerReference: "R" };
    expect(buildCiiXml({ ...d, isAdvance: true }, "RE-1", "ZUGFERD")).toContain("<ram:TypeCode>386</ram:TypeCode>");
    const x = buildCiiXml({ ...d, precedingInvoices: [{ number: "RE-0", date: new Date("2026-03-02") }] }, "RE-2", "ZUGFERD");
    expect(x).toContain("<ram:TypeCode>380</ram:TypeCode>"); expect(x).toContain("RE-0"); expect(x).toContain('format="102"'); expect(x).toContain("xmlns:qdt");
  });
});

describe("yabancı para faturası", () => {
  it("kur sabitlenir, EUR KDV/brüt saklanır, defter EUR toplamına eşit; storno EUR tutarları aynen tersler; avans engellenir", async () => {
    H.order.currency = "USD";
    try {
      await issueInvoiceForOrder(base);
      const inv = H.S.invoices[0]!;
      expect(inv).toMatchObject({ currency: "USD", fxRate: 1.25, grossCents: 22600, grossCentsEur: 18080 });
      expect(inv.taxCentsEur).toBe(Math.round(inv.taxCents / 1.25));
      expect(H.S.ledger.reduce((s, l) => s + Number(l.amountCents), 0)).toBe(18080);
      expect(H.S.ledger.every((l) => l.debitCredit === "S")).toBe(true);
      await stornoInvoice({ tenantId: "t", actorId: "u", invoiceId: inv.id, reason: "x", deps });
      const cn = H.S.invoices[1]!;
      expect(cn).toMatchObject({ kind: "CREDIT_NOTE", fxRate: 1.25, grossCentsEur: -18080, taxCentsEur: -inv.taxCentsEur });
      const cnLedger = H.S.ledger.filter((l) => l.invoiceId === cn.id);
      expect(cnLedger.reduce((s, l) => s + Number(l.amountCents), 0)).toBe(18080);
      expect(cnLedger.every((l) => l.debitCredit === "H")).toBe(true);
      H.S.invoices = [];
      await expect(issueAdvanceInvoice({ ...base, percentBp: 3000 })).rejects.toMatchObject({ code: "advance_currency" });
    } finally { H.order.currency = "EUR"; }
  });
  it("EUR faturada fx alanları boş", async () => {
    await issueInvoiceForOrder(base);
    expect(H.S.invoices[0]).toMatchObject({ fxRate: null, grossCentsEur: null });
  });
  it("XML: BT-6 EUR ve ikinci TaxTotalAmount (EUR)", () => {
    const seller = { name: "S", line1: "x", postalCode: "1", city: "B", country: "DE", vatId: "DE1" };
    const buyer = { name: "B", line1: "x", postalCode: "1", city: "B", country: "DE" };
    const line = { position: 1, description: "d", quantity: 1, unitNetCents: 1000, netCents: 1000, taxRateBp: 1900, taxCents: 190 };
    const x = buildCiiXml({ kind: "INVOICE", currency: "USD", taxScheme: "STANDARD", lines: [line], netCents: 1000, taxCents: 190, grossCents: 1190, paidCents: 0, issueDate: new Date("2026-03-10"), deliveryDate: new Date("2026-03-10"), dueDate: new Date("2026-03-24"), seller, buyer, buyerReference: "R", fx: { rate: 1.25, rateDate: new Date("2026-03-09"), taxCentsEur: 152, grossCentsEur: 952 } }, "RE-1", "ZUGFERD");
    expect(x).toContain("<ram:TaxCurrencyCode>EUR</ram:TaxCurrencyCode>");
    expect(x).toContain('<ram:TaxTotalAmount currencyID="USD">1.90</ram:TaxTotalAmount>');
    expect(x).toContain('<ram:TaxTotalAmount currencyID="EUR">1.52</ram:TaxTotalAmount>');
  });
});

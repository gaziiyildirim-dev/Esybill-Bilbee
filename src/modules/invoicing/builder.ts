import type { TaxScheme } from "./tax";
import type { DraftLine, InvoiceDraft, Party, Seller } from "./types";

export interface OrderForInvoice {
  orderNumber: string;
  currency: string;
  shippingCents: number;
  placedAt: Date;
  items: { sku: string; name: string; quantity: number; unitPriceCents: number; taxRateBp: number }[];
}

/** Rejime göre uygulanan oran. Sıfır oranlı rejimlerde kanalın tahsil ettiği KDV faturadan çıkarılır. */
const CHARGES_TAX: Record<TaxScheme, boolean> = {
  STANDARD: true, REDUCED: true, OSS: true, REVERSE_CHARGE: false, EXPORT_ZERO: false, EXEMPT: false,
};

/**
 * Kanaldan gelen BRÜT fiyatlardan fatura satırları üretir (net = brüt/(1+oran), half-up).
 * Yasal KDV tutarı EN16931 BR-CO-17 gereği oran grubu başına round(matrah × oran)'dır (sumLines);
 * bu yüzden fatura brütü müşterinin ödediğinden en fazla birkaç cent sapabilir.
 * TODO(sor): OSS'te kanalın uyguladığı oranı TaxRule tablosuyla karşılaştır; karma oranlı kargo ücreti için oransal dağıtım.
 */
export function buildLines(order: OrderForInvoice, scheme: TaxScheme): DraftLine[] {
  const charge = CHARGES_TAX[scheme];
  const lines: DraftLine[] = [];

  const mk = (position: number, sku: string | undefined, description: string, qty: number, grossCents: number, channelRateBp: number) => {
    const net = Math.round((grossCents * 10000) / (10000 + channelRateBp));
    const appliedRate = charge ? channelRateBp : 0;
    const netCents = net; // sıfır rejimde de net = brüt − kanal KDV'si
    const taxCents = charge ? Math.round((net * channelRateBp) / 10000) : 0; // satır bilgisi; yasal toplam oran grubundan (sumLines)
    lines.push({
      position, sku, description, quantity: qty,
      unitNetCents: Math.round(netCents / qty),
      netCents, taxRateBp: appliedRate, taxCents,
    });
  };

  order.items.forEach((i, idx) => mk(idx + 1, i.sku || undefined, i.name, i.quantity, i.unitPriceCents * i.quantity, i.taxRateBp));

  if (order.shippingCents > 0) {
    const shipRate = Math.max(0, ...order.items.map((i) => i.taxRateBp)); // basitleştirme (bkz. TODO)
    mk(lines.length + 1, undefined, "Versandkosten", 1, order.shippingCents, shipRate);
  }
  return lines;
}

/** KDV oran grubu başına: round(Σnet × oran). Toplamlar bu değerlerden türetilir. */
export function sumLines(lines: DraftLine[]) {
  const byRate = new Map<number, number>();
  for (const l of lines) byRate.set(l.taxRateBp, (byRate.get(l.taxRateBp) ?? 0) + l.netCents);
  const netCents = lines.reduce((s, l) => s + l.netCents, 0);
  let taxCents = 0;
  for (const [rate, basis] of byRate) taxCents += Math.round((basis * rate) / 10000);
  return { netCents, taxCents, grossCents: netCents + taxCents };
}

export function buildInvoiceDraft(a: {
  order: OrderForInvoice;
  scheme: TaxScheme;
  seller: Seller;
  buyer: Party;
  issueDate: Date;
  deliveryDate?: Date;
  paymentTermsDays: number;
  paid: boolean;
}): InvoiceDraft {
  const lines = buildLines(a.order, a.scheme);
  const t = sumLines(lines);
  const due = new Date(a.issueDate.getTime() + a.paymentTermsDays * 86400000);
  return {
    kind: "INVOICE",
    currency: a.order.currency,
    taxScheme: a.scheme,
    lines,
    ...t,
    paidCents: a.paid ? t.grossCents : 0,
    issueDate: a.issueDate,
    deliveryDate: a.deliveryDate ?? a.order.placedAt,
    dueDate: due,
    seller: a.seller,
    buyer: a.buyer,
    buyerReference: a.buyer.leitwegId ?? a.order.orderNumber,
    orderNumber: a.order.orderNumber,
  };
}

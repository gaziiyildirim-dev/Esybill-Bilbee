import type { SettlementParsed } from "./parse";

export interface LocalOrder { id: string; externalId: string; totalCents: number; shippingCostCents?: number }

export interface OrderReconciliation {
  orderId: string; // kanal sipariş no
  localOrderId: string | null;
  salesCents: number; // ItemPrice (KDV ve kargo dahil, müşterinin ödediği)
  promotionCents: number;
  refundCents: number;
  feesCents: number; // negatif = kesinti
  otherCents: number;
  payoutCents: number; // bu siparişten hesaba geçen net
  profitCents: number | null; // payout − kargo maliyeti (maliyet yoksa null). TODO(sor): ürün alış maliyeti (COGS)
  totalDiffCents: number | null; // (sales + promotion) − yerel sipariş tutarı
}

export interface ReconciliationReport {
  settlementId: string;
  integrityOk: boolean; // tüm satırlar toplamı = başlıktaki total-amount
  integrityDiffCents: number;
  orders: OrderReconciliation[];
  unmatchedOrderIds: string[];
  mismatches: OrderReconciliation[]; // tutar farkı olanlar
  nonOrderCents: number; // siparişe bağlanmayan kalemler (depolama, abonelik vb.)
  totals: { salesCents: number; feesCents: number; refundCents: number; payoutCents: number };
}

/** Saf fonksiyon: ağ/DB yok. Komisyon ve kesintileri siparişe bağlar, farkları işaretler. */
export function reconcile(s: SettlementParsed, local: LocalOrder[], toleranceCents = 0): ReconciliationReport {
  const byExt = new Map(local.map((o) => [o.externalId, o]));
  const acc = new Map<string, OrderReconciliation>();
  let nonOrder = 0;

  for (const l of s.lines) {
    if (!l.orderId) { nonOrder += l.amountCents; continue; }
    let r = acc.get(l.orderId);
    if (!r) {
      const lo = byExt.get(l.orderId);
      r = { orderId: l.orderId, localOrderId: lo?.id ?? null, salesCents: 0, promotionCents: 0, refundCents: 0, feesCents: 0, otherCents: 0, payoutCents: 0, profitCents: null, totalDiffCents: null };
      acc.set(l.orderId, r);
    }
    switch (l.kind) {
      case "sale": r.salesCents += l.amountCents; break;
      case "promotion": r.promotionCents += l.amountCents; break;
      case "refund": r.refundCents += l.amountCents; break;
      case "fee": r.feesCents += l.amountCents; break;
      default: r.otherCents += l.amountCents;
    }
    r.payoutCents += l.amountCents;
  }

  const orders = [...acc.values()];
  for (const r of orders) {
    const lo = byExt.get(r.orderId);
    if (lo) {
      r.totalDiffCents = r.salesCents + r.promotionCents - lo.totalCents;
      if (lo.shippingCostCents != null) r.profitCents = r.payoutCents - lo.shippingCostCents;
    }
  }

  const sumAll = s.lines.reduce((t, l) => t + l.amountCents, 0);
  const sum = (f: (o: OrderReconciliation) => number) => orders.reduce((t, o) => t + f(o), 0);
  return {
    settlementId: s.settlementId,
    integrityOk: sumAll === s.totalCents,
    integrityDiffCents: s.totalCents - sumAll,
    orders,
    unmatchedOrderIds: orders.filter((o) => !o.localOrderId).map((o) => o.orderId),
    mismatches: orders.filter((o) => o.totalDiffCents != null && Math.abs(o.totalDiffCents) > toleranceCents && o.refundCents === 0),
    nonOrderCents: nonOrder,
    totals: { salesCents: sum((o) => o.salesCents), feesCents: sum((o) => o.feesCents), refundCents: sum((o) => o.refundCents), payoutCents: sum((o) => o.payoutCents) },
  };
}

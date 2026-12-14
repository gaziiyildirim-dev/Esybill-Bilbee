export interface MarginItem { sku: string; name: string; quantity: number; unitGrossCents: number; taxRateBp: number }
export interface MarginOrder { items: MarginItem[]; shippingCents: number; shippingCostCents: number; channelFeesCents: number }
export interface ProductMargin { sku: string; name: string; quantity: number; netRevenueCents: number; costCents: number | null; marginCents: number | null; marginPct: number | null }
export interface MarginReport { products: ProductMargin[]; totals: { orders: number; netRevenueCents: number; costedRevenueCents: number; cogsCents: number; itemMarginCents: number; marginPct: number | null; shippingNetCents: number; shippingCostCents: number; channelFeesCents: number; contributionCents: number }; missingCost: string[] }

const net = (gross: number, bp: number) => Math.round((gross * 10000) / (10000 + bp));

/** Marj (NET). Maliyet = ürün maliyeti ‖ en ucuz tedarikçi fiyatı; maliyeti bilinmeyen kalemler marj yüzdesine KATILMAZ (sahte %100 marj olmasın) ve ayrıca listelenir.
 *  Kargo geliri, siparişin en yüksek tutarlı kaleminin KDV oranıyla netlenir (yaklaşım; çok oranlı sepetlerde yasal pay dağılımı yapılmaz).
 *  Katkı payı = kalem marjı (maliyeti bilinenler) + net kargo geliri − kargo maliyeti − kanal komisyonu. */
export function computeMargin(orders: MarginOrder[], costBySku: ReadonlyMap<string, number>): MarginReport {
  const acc = new Map<string, { name: string; qty: number; rev: number; revCosted: number; cogs: number }>();
  let shipNet = 0, shipCost = 0, fees = 0;
  for (const o of orders) {
    const top = [...o.items].sort((x, y) => y.quantity * y.unitGrossCents - x.quantity * x.unitGrossCents)[0];
    shipNet += top ? net(o.shippingCents, top.taxRateBp) : o.shippingCents;
    shipCost += o.shippingCostCents; fees += o.channelFeesCents;
    for (const i of o.items) {
      const rev = net(i.quantity * i.unitGrossCents, i.taxRateBp);
      const cost = costBySku.get(i.sku);
      const a = acc.get(i.sku) ?? { name: i.name, qty: 0, rev: 0, revCosted: 0, cogs: 0 };
      a.qty += i.quantity; a.rev += rev;
      if (cost !== undefined) { a.revCosted += rev; a.cogs += cost * i.quantity; }
      acc.set(i.sku, a);
    }
  }
  const products: ProductMargin[] = [...acc].map(([sku, a]) => {
    const known = costBySku.has(sku);
    const m = known ? a.revCosted - a.cogs : null;
    return { sku, name: a.name, quantity: a.qty, netRevenueCents: a.rev, costCents: known ? a.cogs : null, marginCents: m, marginPct: m !== null && a.revCosted > 0 ? Math.round((m / a.revCosted) * 1000) / 10 : null };
  }).sort((x, y) => (y.marginCents ?? -Infinity) - (x.marginCents ?? -Infinity));
  const rev = products.reduce((s, p) => s + p.netRevenueCents, 0);
  const costedRev = [...acc.values()].reduce((s, a) => s + a.revCosted, 0);
  const cogs = [...acc.values()].reduce((s, a) => s + a.cogs, 0);
  const itemMargin = costedRev - cogs;
  return {
    products,
    totals: { orders: orders.length, netRevenueCents: rev, costedRevenueCents: costedRev, cogsCents: cogs, itemMarginCents: itemMargin, marginPct: costedRev > 0 ? Math.round((itemMargin / costedRev) * 1000) / 10 : null, shippingNetCents: shipNet, shippingCostCents: shipCost, channelFeesCents: fees, contributionCents: itemMargin + shipNet - shipCost - fees },
    missingCost: [...acc.keys()].filter((sku) => !costBySku.has(sku)).sort(),
  };
}

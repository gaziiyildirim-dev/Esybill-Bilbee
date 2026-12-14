export interface PickOrder { orderNumber: string; items: { sku: string; name: string; quantity: number }[] }

/** SKU bazında toplam adet (aynı SKU farklı ad yazımıyla bile birleşir), depoda yürüme sırası için SKU'ya göre sıralı; SKU'suz kalemler ada göre en sonda. */
export function buildPickList(orders: PickOrder[]) {
  const map = new Map<string, { sku: string; name: string; quantity: number; orders: Set<string> }>();
  let total = 0;
  for (const o of orders) for (const i of o.items) {
    const k = i.sku ? `s:${i.sku}` : `n:${i.name}`;
    const e = map.get(k) ?? { sku: i.sku, name: i.name, quantity: 0, orders: new Set<string>() };
    e.quantity += i.quantity; e.orders.add(o.orderNumber); map.set(k, e); total += i.quantity;
  }
  const lines = [...map.values()].map((e) => ({ sku: e.sku, name: e.name, quantity: e.quantity, orders: [...e.orders] }))
    .sort((a, b) => (a.sku && !b.sku ? -1 : !a.sku && b.sku ? 1 : (a.sku || a.name).localeCompare(b.sku || b.name, "de", { numeric: true })));
  return { lines, totalQuantity: total };
}

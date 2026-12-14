export interface Tier { minQty: number; priceCents: number }

/** Birim fiyat (BRÜT, cent). Öncelik: adet kademesi (en yüksek minQty ≤ adet, sabit fiyat) → grup indirimi (liste fiyatından, yuvarlanır) → liste fiyatı. */
export function resolveUnitPrice(a: { baseCents: number; discountBp?: number; tiers?: Tier[]; qty: number }): { priceCents: number; source: "tier" | "discount" | "base" } {
  const hit = (a.tiers ?? []).filter((t) => t.minQty <= a.qty).sort((x, y) => y.minQty - x.minQty)[0];
  if (hit) return { priceCents: hit.priceCents, source: "tier" };
  const d = a.discountBp ?? 0;
  if (d > 0) return { priceCents: Math.round((a.baseCents * (10000 - d)) / 10000), source: "discount" };
  return { priceCents: a.baseCents, source: "base" };
}

/** Ürünün vergi sınıfından satır KDV oranı (bp). OSS/yurtdışı oranı elle girilen siparişlerde uygulanmaz (varsayılan 19%). */
export function taxRateBpFor(taxClass: string): number {
  return taxClass === "REDUCED" ? 700 : taxClass === "STANDARD" || taxClass === "OSS" ? 1900 : 0;
}

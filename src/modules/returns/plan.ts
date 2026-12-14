import { AppError } from "../core/errors";

export interface ReturnableItem { id: string; sku: string; quantity: number }
export interface ReturnPick { orderItemId: string; quantity: number }

/** Saf doğrulama: iade adedi, sipariş adedi eksi daha önce iade edilenleri aşamaz. */
export function planReturn(items: ReturnableItem[], alreadyReturned: Map<string, number>, picks: ReturnPick[]) {
  const clean = picks.filter((p) => p.quantity > 0);
  if (!clean.length) throw new AppError("return_empty");
  const seen = new Set<string>();
  const out = clean.map((p) => {
    const it = items.find((i) => i.id === p.orderItemId);
    if (!it || seen.has(p.orderItemId) || !Number.isInteger(p.quantity)) throw new AppError("return_invalid");
    seen.add(p.orderItemId);
    if (p.quantity > it.quantity - (alreadyReturned.get(it.id) ?? 0)) throw new AppError("return_exceeds", { sku: it.sku });
    return { orderItemId: it.id, sku: it.sku, quantity: p.quantity };
  });
  const fully = items.every((i) => (alreadyReturned.get(i.id) ?? 0) + (out.find((o) => o.orderItemId === i.id)?.quantity ?? 0) === i.quantity);
  return { items: out, fullyReturned: fully };
}

/** İade satırlarını fatura satır pozisyonlarına SKU ile eşler (aynı SKU'lu satırlar sırayla doldurulur). */
export function picksForCredit(invoiceLines: { position: number; sku?: string | null; quantity: number }[], items: { sku: string; quantity: number }[]) {
  const picks: { position: number; quantity: number }[] = [];
  for (const it of items) {
    let left = it.quantity;
    for (const l of invoiceLines.filter((x) => x.sku === it.sku)) {
      if (left <= 0) break;
      const q = Math.min(left, l.quantity);
      picks.push({ position: l.position, quantity: q });
      left -= q;
    }
    if (left > 0) throw new AppError("return_no_invoice_line", { sku: it.sku });
  }
  return picks;
}

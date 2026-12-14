export interface PackItem { sku: string; ean?: string | null; name: string; quantity: number }
export type ScanResult = { kind: "ok"; index: number } | { kind: "complete_line"; index: number } | { kind: "unknown" };

const norm = (s: string) => s.trim().toUpperCase();

/** Tarama: EAN veya SKU ile satırı bulur; satır zaten tamamsa "complete_line" (fazla ürün), eşleşmezse "unknown". Çoklu eşleşmede henüz tamamlanmamış ilk satır seçilir. */
export function applyScan(items: PackItem[], packed: number[], code: string): ScanResult {
  const c = norm(code);
  if (!c) return { kind: "unknown" };
  const hits = items.map((it, i) => ({ it, i })).filter(({ it }) => norm(it.sku) === c || (it.ean && norm(it.ean) === c));
  if (!hits.length) return { kind: "unknown" };
  const open = hits.find(({ it, i }) => (packed[i] ?? 0) < it.quantity);
  return open ? { kind: "ok", index: open.i } : { kind: "complete_line", index: hits[0]!.i };
}

export const isComplete = (items: PackItem[], packed: number[]) => items.length > 0 && items.every((it, i) => (packed[i] ?? 0) >= it.quantity);

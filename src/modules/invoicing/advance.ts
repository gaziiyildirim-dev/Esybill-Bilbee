import { buildLines, sumLines, type OrderForInvoice } from "./builder";
import type { TaxScheme } from "./tax";
import type { DraftLine } from "./types";
import { formatDateDe } from "./format";

/** En büyük kalan yöntemiyle: Σ sonuç = total. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let rest = total - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) { const idx = order[k]![1]; out[idx] = out[idx]! + 1; }
  return out;
}

const rateTxt = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 1 : 0)} %`;

/** Anzahlungsrechnung satırları: sipariş brütünün KDV oranı gruplarına oransal bölünen brüt avans → oran başına net/KDV (karma oranlı siparişte oran başına ayrı satır, §14 Abs. 5 UStG). */
export function buildAdvanceLines(order: OrderForInvoice, scheme: TaxScheme, advanceGrossCents: number): DraftLine[] {
  const base = buildLines(order, scheme);
  const groups = new Map<number, number>();
  for (const l of base) groups.set(l.taxRateBp, (groups.get(l.taxRateBp) ?? 0) + l.netCents + l.taxCents);
  const rates = [...groups.keys()].sort((a, b) => b - a);
  const shares = allocate(advanceGrossCents, rates.map((r) => groups.get(r)!));
  const multi = rates.length > 1;
  const lines: DraftLine[] = [];
  rates.forEach((rate, i) => {
    const gross = shares[i]!;
    if (gross <= 0) return;
    const net = Math.round((gross * 10000) / (10000 + rate));
    lines.push({ position: lines.length + 1, description: `Anzahlung auf Bestellung ${order.orderNumber}${multi ? ` (${rateTxt(rate)} USt)` : ""}`, quantity: 1, unitNetCents: net, netCents: net, taxRateBp: rate, taxCents: Math.round((net * rate) / 10000) });
  });
  return lines;
}

export interface PriorAdvance { number: string; issueDate: Date; lines: { taxRateBp: number; netCents: number; taxCents: number }[] }

/** Schlussrechnung: önceki avans faturalarının net+KDV tutarlarını oran başına negatif satır olarak düşer. */
export function buildDeductionLines(advances: PriorAdvance[], startPosition: number): DraftLine[] {
  const lines: DraftLine[] = [];
  for (const adv of advances) {
    const multi = adv.lines.length > 1;
    for (const l of adv.lines) {
      lines.push({ position: startPosition + lines.length, description: `abzüglich Anzahlung ${adv.number} vom ${formatDateDe(adv.issueDate)}${multi ? ` (${rateTxt(l.taxRateBp)} USt)` : ""}`, quantity: 1, unitNetCents: -l.netCents, netCents: -l.netCents, taxRateBp: l.taxRateBp, taxCents: -l.taxCents });
    }
  }
  return lines;
}

export { sumLines };

export interface IssuedInvoiceLine {
  position: number;
  sku?: string | null;
  description: string;
  quantity: number;
  unitNetCents: number;
  taxRateBp: number;
  netCents: number;
  taxCents: number;
}

export interface IssuedInvoice {
  id: string;
  number: string;
  netCents: number;
  taxCents: number;
  grossCents: number;
  lines: IssuedInvoiceLine[];
}

/**
 * Kesilmiş faturayı asla değiştirmez; ters işaretli CREDIT_NOTE taslağı üretir.
 * Numara atama ve ISSUED'a geçiş, NumberSeries kilidiyle transaction içinde yapılır.
 */
export function buildCreditNoteDraft(orig: IssuedInvoice) {
  return {
    kind: "CREDIT_NOTE" as const,
    status: "DRAFT" as const,
    correctsInvoiceId: orig.id,
    description: `Storno zu ${orig.number}`,
    netCents: -orig.netCents,
    taxCents: -orig.taxCents,
    grossCents: -orig.grossCents,
    lines: orig.lines.map((l) => ({
      ...l,
      quantity: -l.quantity,
      netCents: -l.netCents,
      taxCents: -l.taxCents,
    })),
  };
}

import { AppError } from "../core/errors";
import { sumLines } from "./builder";
import type { DraftLine } from "./types";

export interface PartialSelection { position: number; quantity: number }

/**
 * Kısmi alacak dekontu satırları. `credited`: aynı faturaya daha önce kesilmiş alacak dekontlarında satır başına iade edilen adet+net.
 * Son kalan adet iade edilirken kalan net tutarın tamamı alınır (yuvarlama kayması olmaz); toplam asla orijinali aşamaz.
 * Dönen satırlar negatiftir; KDV oran-grubu başına round(Σ|net| × oran) hesaplanır (BR-CO-17) ve negatiflenir.
 */
export function buildPartialCreditLines(
  orig: IssuedInvoiceLine[],
  credited: Map<number, { quantity: number; netCents: number }>,
  picks: PartialSelection[],
) {
  if (!picks.length) throw new AppError("partial_empty");
  const seen = new Set<number>();
  const out: DraftLine[] = [];
  for (const p of picks) {
    if (seen.has(p.position)) throw new AppError("partial_invalid");
    seen.add(p.position);
    const l = orig.find((x) => x.position === p.position);
    if (!l || !Number.isInteger(p.quantity) || p.quantity <= 0) throw new AppError("partial_invalid");
    const c = credited.get(l.position) ?? { quantity: 0, netCents: 0 };
    const remQty = l.quantity - c.quantity;
    if (p.quantity > remQty) throw new AppError("partial_exceeds", { sku: l.sku ?? String(l.position) });
    const remNet = l.netCents - c.netCents;
    const net = p.quantity === remQty ? remNet : Math.round((l.netCents * p.quantity) / l.quantity);
    out.push({ position: l.position, sku: l.sku ?? undefined, description: l.description, quantity: -p.quantity, unitNetCents: l.unitNetCents, netCents: -net, taxRateBp: l.taxRateBp, taxCents: 0 });
  }
  const pos = sumLines(out.map((l) => ({ ...l, netCents: -l.netCents })));
  // satır KDV'si: grup toplamından türetilir; satıra yansıtılan değer yalnızca bilgidir
  for (const l of out) l.taxCents = -Math.round((-l.netCents * l.taxRateBp) / 10000);
  return { lines: out, netCents: -pos.netCents, taxCents: -pos.taxCents, grossCents: -pos.grossCents };
}

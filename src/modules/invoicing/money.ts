/** Tüm tutarlar cent (tam sayı). KDV oranı basis point (1900 = %19). */

export interface LineInput {
  quantity: number;
  unitNetCents: number;
  taxRateBp: number;
}

export interface LineResult {
  netCents: number;
  taxCents: number;
}

/** Satır başına half-up yuvarlama (CLAUDE.md kural 3). */
export function computeLine(l: LineInput): LineResult {
  const netCents = l.quantity * l.unitNetCents;
  const taxCents = Math.floor((netCents * l.taxRateBp + 5000) / 10000);
  return { netCents, taxCents };
}

export function computeTotals(lines: LineInput[]) {
  let net = 0;
  let tax = 0;
  for (const l of lines) {
    const r = computeLine(l);
    net += r.netCents;
    tax += r.taxCents;
  }
  return { netCents: net, taxCents: tax, grossCents: net + tax };
}

/** Brüt fiyattan (pazaryeri) net/KDV ayrıştırma. */
export function splitGross(grossCents: number, taxRateBp: number) {
  const netCents = Math.round((grossCents * 10000) / (10000 + taxRateBp));
  return { netCents, taxCents: grossCents - netCents };
}

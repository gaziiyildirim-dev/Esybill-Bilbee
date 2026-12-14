/** Desteklenen yabancı para birimleri (2 ondalıklı; ECB günlük kurunda bulunan). */
export const FX_CURRENCIES = ["USD", "GBP", "CHF", "PLN", "CZK", "SEK", "DKK", "NOK", "AUD", "CAD"] as const;
export type FxCurrency = (typeof FX_CURRENCIES)[number];
export const isFxCurrency = (c: string): c is FxCurrency => (FX_CURRENCIES as readonly string[]).includes(c);
export const MAX_RATE_AGE_DAYS = 7; // ECB yalnızca iş günü yayımlar; hafta sonu/tatil için tolerans

/** yabancı cent → EUR cent (işaret simetrik yarım-yukarı yuvarlama). rate = 1 EUR kaç yabancı birim. */
export function toEurCents(cents: number, rate: number): number {
  if (!(rate > 0) || !Number.isFinite(rate)) throw new Error("rate_invalid");
  return Math.sign(cents) * Math.round(Math.abs(cents) / rate);
}

/** ECB eurofxref-daily.xml ayrıştırma (hafif; yalnızca Cube/time + Cube currency/rate). */
export function parseEcbDaily(xml: string): { date: Date; rates: Partial<Record<FxCurrency, number>> } | null {
  const d = /<Cube[^>]*\btime=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml);
  if (!d) return null;
  const rates: Partial<Record<FxCurrency, number>> = {};
  for (const m of xml.matchAll(/<Cube[^>]*\bcurrency=['"]([A-Z]{3})['"][^>]*\brate=['"]([0-9.]+)['"]/g)) {
    const cur = m[1]!, r = Number(m[2]);
    if (isFxCurrency(cur) && r > 0 && Number.isFinite(r)) rates[cur] = r;
  }
  return Object.keys(rates).length ? { date: new Date(`${d[1]}T00:00:00Z`), rates } : null;
}

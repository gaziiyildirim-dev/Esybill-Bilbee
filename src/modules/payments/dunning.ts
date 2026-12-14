export interface DunningConfig { firstAfterDays: number; stepDays: number; maxLevel: 1 | 2 | 3; feesCents: [number, number, number] }
export const DEFAULT_DUNNING: DunningConfig = { firstAfterDays: 3, stepDays: 14, maxLevel: 3, feesCents: [0, 0, 0] };

/**
 * Hangi kademede hatırlatma gerekir? Vade + firstAfterDays sonrası seviye 1; sonraki her stepDays için +1.
 * Zaten gönderilmiş en yüksek kademe `sent` ile verilir; en fazla 1 kademe ileri gidilir (atlama yok).
 */
export function nextDunningLevel(a: { dueDate: Date; now: Date; openCents: number; sentLevel: number }, cfg: DunningConfig = DEFAULT_DUNNING): 1 | 2 | 3 | null {
  if (a.openCents <= 0) return null;
  const daysOver = Math.floor((a.now.getTime() - a.dueDate.getTime()) / 86400000);
  if (daysOver < cfg.firstAfterDays) return null;
  const reached = 1 + Math.floor((daysOver - cfg.firstAfterDays) / cfg.stepDays);
  const target = Math.min(reached, cfg.maxLevel);
  const next = a.sentLevel + 1;
  return next <= target ? (next as 1 | 2 | 3) : null;
}

/**
 * Verzugszinsen § 288 BGB: Basiszins + 5 Prozentpunkte (Verbraucher) bzw. + 9 Prozentpunkte (Geschäftsverkehr, B2B), tagesgenau auf 365 Tage.
 * Basiszins ändert sich halbjährlich (Bundesbank) und wird vom Händler gepflegt; ohne Basiszins → 0 (keine Zinsen).
 * Ergebnis ist ein Vorschlag, keine Rechtsberatung.
 */
export function interestCents(openCents: number, daysOver: number, baseRateBp: number | null | undefined, b2b: boolean): number {
  if (baseRateBp == null || openCents <= 0 || daysOver <= 0) return 0;
  const rateBp = Math.max(0, baseRateBp + (b2b ? 900 : 500));
  return Math.round((openCents * rateBp * daysOver) / (10000 * 365));
}

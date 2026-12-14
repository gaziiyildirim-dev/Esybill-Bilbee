/** Nakit akışı tahmini (saf fonksiyon). Banka bakiyesi bilinmediği için GÖRECELİ (kümülatif net değişim) gösterilir.
 *  Varsayımlar (kullanıcıya gösterilir): müşteri vade + tarihsel ortalama gecikme; vadesi geçmişler now+14 gün; PO ödemesi = sipariş + teslim süresi + ödeme vadesi. */
export interface Inflow { openCents: number; dueDate: Date | null }
export interface Outflow { cents: number; dueDate: Date }
export interface CashWeek { start: Date; inCents: number; outCents: number; netCents: number; cumulativeCents: number }
export interface CashForecast { weeks: CashWeek[]; overdueCents: number; beyondInCents: number; beyondOutCents: number; delayDays: number }

const DAY = 86400000;
export const OVERDUE_ASSUME_DAYS = 14;
export const MAX_DELAY_DAYS = 60;

/** Tarihsel ortalama ödeme gecikmesi (gün). Örnek yoksa 0. Erken ödemeler 0 sayılır; uç değerler kırpılır. */
export function averageDelayDays(samples: { dueDate: Date; paidAt: Date }[]): number {
  if (!samples.length) return 0;
  const d = samples.map((s) => Math.min(MAX_DELAY_DAYS, Math.max(0, (s.paidAt.getTime() - s.dueDate.getTime()) / DAY)));
  return Math.round(d.reduce((a, b) => a + b, 0) / d.length);
}

const weekStart = (d: Date) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const wd = (x.getUTCDay() + 6) % 7; return new Date(x.getTime() - wd * DAY); };

export function buildCashflow(a: { now: Date; inflows: Inflow[]; outflows: Outflow[]; delayDays: number; weeks?: number }): CashForecast {
  const n = Math.min(26, Math.max(1, a.weeks ?? 13));
  const first = weekStart(a.now);
  const weeks: CashWeek[] = Array.from({ length: n }, (_, i) => ({ start: new Date(first.getTime() + i * 7 * DAY), inCents: 0, outCents: 0, netCents: 0, cumulativeCents: 0 }));
  const end = first.getTime() + n * 7 * DAY;
  const idx = (t: number) => Math.max(0, Math.floor((t - first.getTime()) / (7 * DAY)));
  let overdueCents = 0, beyondIn = 0, beyondOut = 0;
  for (const i of a.inflows) {
    if (i.openCents <= 0) continue;
    const due = i.dueDate ?? a.now;
    let at: number;
    if (due.getTime() < a.now.getTime()) { overdueCents += i.openCents; at = a.now.getTime() + OVERDUE_ASSUME_DAYS * DAY; }
    else at = due.getTime() + a.delayDays * DAY;
    if (at >= end) beyondIn += i.openCents; else weeks[idx(at)]!.inCents += i.openCents;
  }
  for (const o of a.outflows) {
    if (o.cents <= 0) continue;
    const at = Math.max(o.dueDate.getTime(), a.now.getTime());
    if (at >= end) beyondOut += o.cents; else weeks[idx(at)]!.outCents += o.cents;
  }
  let cum = 0;
  for (const w of weeks) { w.netCents = w.inCents - w.outCents; cum += w.netCents; w.cumulativeCents = cum; }
  return { weeks, overdueCents, beyondInCents: beyondIn, beyondOutCents: beyondOut, delayDays: a.delayDays };
}

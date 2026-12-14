export type Interval = "MONTHLY" | "QUARTERLY" | "YEARLY";
const STEP: Record<Interval, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

const daysInMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** Bir sonraki çalışma günü: anchorDay (1-31) ay sonuna kırpılır; sürüklenme olmaz (31 → 28 → 31). Saat 00:00 UTC. */
export function nextRun(from: Date, interval: Interval, anchorDay: number): Date {
  const total = from.getUTCFullYear() * 12 + from.getUTCMonth() + STEP[interval];
  const y = Math.floor(total / 12), m = total % 12;
  return new Date(Date.UTC(y, m, Math.min(Math.max(1, anchorDay), daysInMonth(y, m))));
}

/** İlk çalışma tarihinden (gün başı UTC) anchorDay türetilir. */
export const startOfDayUtc = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Vadesi gelmiş ama kaçırılmış dönemler (worker kapalıydı): hepsi üretilir mi? Hayır — en fazla MAX_CATCHUP; fazlası atlanır ve işaretlenir. */
export const MAX_CATCHUP = 3;

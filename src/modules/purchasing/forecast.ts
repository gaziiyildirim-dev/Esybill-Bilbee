/**
 * Yeniden sipariş önerisi: basit, açıklanabilir hesap (LLM yok).
 * Günlük satış hızı = son pencere günündeki SEVKİYAT / pencere. Mevsimsellik ve kampanya etkisi YOK (bilinen sınır).
 * Güvenlik stoğu = safetyDays günlük satış. Sipariş-hedefi = yeniden sipariş noktası + coverDays günlük satış.
 */
export interface ForecastInput {
  sold: number; windowDays: number;
  available: number; incoming: number;
  leadTimeDays: number; minStock: number; minOrderQty?: number;
  safetyDays?: number; coverDays?: number;
}
export type Urgency = "critical" | "soon" | "ok";
export interface Forecast { dailyRate: number; daysOfCover: number | null; reorderPoint: number; qty: number; urgency: Urgency }

export function suggestReorder(i: ForecastInput): Forecast {
  const safety = i.safetyDays ?? 7, cover = i.coverDays ?? 14, moq = Math.max(1, i.minOrderQty ?? 1);
  const dailyRate = i.windowDays > 0 ? Math.max(0, i.sold) / i.windowDays : 0;
  const reorderPoint = Math.max(i.minStock, Math.ceil(dailyRate * (i.leadTimeDays + safety)));
  const position = i.available + i.incoming;
  const daysOfCover = dailyRate > 0 ? i.available / dailyRate : null;
  let qty = 0;
  if (position < reorderPoint || (dailyRate === 0 && i.minStock > 0 && position < i.minStock)) {
    const target = reorderPoint + Math.ceil(dailyRate * cover);
    qty = Math.max(1, target - position);
    qty = Math.ceil(qty / moq) * moq;
  }
  let urgency: Urgency = "ok";
  if (qty > 0) urgency = (dailyRate > 0 && i.available + i.incoming <= 0) || (daysOfCover !== null && daysOfCover < i.leadTimeDays && i.incoming === 0) || i.available <= 0 ? "critical" : "soon";
  return { dailyRate, daysOfCover, reorderPoint, qty, urgency };
}

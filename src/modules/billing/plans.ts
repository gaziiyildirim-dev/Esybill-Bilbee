/**
 * Rakiplerdeki "hacim cezası"nı kapatmak için: sabit, öngörülebilir fiyat; sipariş başı ek ücret yok.
 * TODO(sor): Fiyatlar ve limitler ürün kararıdır; aşağıdakiler yer tutucudur.
 * Limit aşımında hizmet kesilmez; "yumuşak limit" → uyarı + üst plana geçiş önerisi.
 */
export type Plan = "FREE" | "STARTER" | "PRO" | "SCALE";

export interface PlanLimits {
  ordersPerMonth: number | null; // null = sınırsız
  channels: number | null;
  seats: number | null;
  accountantSeats: number | null; // Steuerberater her zaman ücretsiz
  aiInboundDocsPerMonth: number | null;
  priceMonthlyEurCents: number; // TODO(sor)
}

export const PLANS: Record<Plan, PlanLimits> = {
  FREE:    { ordersPerMonth: 50,    channels: 1,    seats: 1,    accountantSeats: null, aiInboundDocsPerMonth: 10,   priceMonthlyEurCents: 0 },
  STARTER: { ordersPerMonth: 500,   channels: 3,    seats: 3,    accountantSeats: null, aiInboundDocsPerMonth: 100,  priceMonthlyEurCents: 2900 },
  PRO:     { ordersPerMonth: 3000,  channels: 10,   seats: 10,   accountantSeats: null, aiInboundDocsPerMonth: 1000, priceMonthlyEurCents: 7900 },
  SCALE:   { ordersPerMonth: null,  channels: null, seats: null, accountantSeats: null, aiInboundDocsPerMonth: null, priceMonthlyEurCents: 19900 },
};

export type Metric = "orders" | "channels" | "seats" | "aiDocs";

export interface LimitCheck {
  ok: boolean;
  limit: number | null;
  used: number;
  /** ≥%80 → uyarı göster */
  warn: boolean;
  suggestUpgradeTo?: Plan;
}

const KEY: Record<Metric, keyof PlanLimits> = {
  orders: "ordersPerMonth", channels: "channels", seats: "seats", aiDocs: "aiInboundDocsPerMonth",
};
const ORDER: Plan[] = ["FREE", "STARTER", "PRO", "SCALE"];

export function checkLimit(plan: Plan, metric: Metric, used: number): LimitCheck {
  const limit = PLANS[plan][KEY[metric]] as number | null;
  if (limit === null) return { ok: true, limit, used, warn: false };
  const ok = used < limit;
  const next = ORDER[ORDER.indexOf(plan) + 1];
  return {
    ok,
    limit,
    used,
    warn: used >= limit * 0.8,
    suggestUpgradeTo: !ok || used >= limit * 0.8 ? next : undefined,
  };
}

/** Stripe price id → plan eşlemesi env'den okunur. */
export function planFromPriceId(priceId: string, env: Record<string, string | undefined> = process.env): Plan | null {
  const map: Record<string, Plan> = {};
  if (env.STRIPE_PRICE_STARTER) map[env.STRIPE_PRICE_STARTER] = "STARTER";
  if (env.STRIPE_PRICE_PRO) map[env.STRIPE_PRICE_PRO] = "PRO";
  if (env.STRIPE_PRICE_SCALE) map[env.STRIPE_PRICE_SCALE] = "SCALE";
  return map[priceId] ?? null;
}

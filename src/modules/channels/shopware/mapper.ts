import { z } from "zod";
import type { UnifiedOrder } from "../types";

const num = z.number().nullish();
const Tax = z.object({ tax: num, taxRate: num, price: num });
const Price = z.object({ totalPrice: num, calculatedTaxes: z.array(Tax).nullish() }).nullish();
const Addr = z.object({
  firstName: z.string().nullish(), lastName: z.string().nullish(), company: z.string().nullish(),
  street: z.string().nullish(), additionalAddressLine1: z.string().nullish(), zipcode: z.string().nullish(), city: z.string().nullish(),
  country: z.object({ iso: z.string().nullish() }).nullish(),
}).nullish();
const ShopwareOrder = z.object({
  id: z.string(),
  orderNumber: z.string(),
  orderDateTime: z.string(),
  amountTotal: z.number(),
  taxStatus: z.string().nullish(),
  price: z.object({ taxStatus: z.string().nullish() }).nullish(),
  shippingCosts: Price,
  currency: z.object({ isoCode: z.string().nullish() }).nullish(),
  orderCustomer: z.object({ email: z.string().nullish(), firstName: z.string().nullish(), lastName: z.string().nullish(), company: z.string().nullish(), vatIds: z.array(z.string()).nullish() }).nullish(),
  billingAddress: Addr,
  deliveries: z.array(z.object({ shippingOrderAddress: Addr })).nullish(),
  transactions: z.array(z.object({ stateMachineState: z.object({ technicalName: z.string().nullish() }).nullish() })).nullish(),
  lineItems: z.array(z.object({
    type: z.string().nullish(), label: z.string(), quantity: z.number().int(),
    unitPrice: z.number(), payload: z.object({ productNumber: z.string().nullish() }).passthrough().nullish(), price: Price,
  })).default([]),
});

const cents = (n: number) => Math.round(n * 100 + (n >= 0 ? 1e-7 : -1e-7));
const fullName = (a?: { firstName?: string | null; lastName?: string | null } | null) => [a?.firstName, a?.lastName].filter(Boolean).join(" ");

/** Shopware 6 Admin-API /search/order (plain JSON). Brutto/Netto je taxStatus: bei "net" wird die Steuer aufgeschlagen. UNVERIFIZIERT gegen Live-Shop. */
export function shopwareOrderToUnified(raw: unknown): UnifiedOrder {
  const o = ShopwareOrder.parse(raw);
  const status = o.taxStatus ?? o.price?.taxStatus ?? "gross";
  const toAddr = (a: z.infer<typeof Addr>) => ({ line1: a?.street ?? "", line2: a?.additionalAddressLine1 ?? undefined, city: a?.city ?? "", postalCode: a?.zipcode ?? "", country: (a?.country?.iso ?? "").toUpperCase() });
  const billing = toAddr(o.billingAddress);
  const ship = toAddr(o.deliveries?.[0]?.shippingOrderAddress ?? o.billingAddress);
  const c = o.orderCustomer;
  const items = o.lineItems.filter((li) => (li.type ?? "product") === "product").map((li) => {
    const taxes = li.price?.calculatedTaxes ?? [];
    const rate = status === "tax-free" ? 0 : (taxes[0]?.taxRate ?? 19);
    const taxTotal = taxes.reduce((s, t) => s + (t.tax ?? 0), 0);
    const unit = status === "net" ? li.unitPrice + taxTotal / li.quantity : li.unitPrice;
    return { sku: li.payload?.productNumber ?? "", name: li.label, quantity: li.quantity, unitGrossCents: cents(unit), taxRateBp: Math.round(rate * 100) };
  });
  const shipTax = (o.shippingCosts?.calculatedTaxes ?? []).reduce((s, t) => s + (t.tax ?? 0), 0);
  const shipping = (o.shippingCosts?.totalPrice ?? 0) + (status === "net" ? shipTax : 0);
  const lastTx = o.transactions?.[o.transactions.length - 1]?.stateMachineState?.technicalName;
  return {
    channelType: "SHOPWARE",
    externalId: o.id,
    placedAt: new Date(o.orderDateTime),
    currency: o.currency?.isoCode ?? "EUR",
    customer: { name: fullName(c) || fullName(o.billingAddress) || "Shopware-Kunde", email: c?.email ?? undefined, company: c?.company ?? o.billingAddress?.company ?? undefined, vatId: c?.vatIds?.[0] ?? undefined },
    billingAddress: billing, shippingAddress: ship,
    items,
    shippingCents: cents(shipping),
    totalCents: cents(o.amountTotal),
    paid: lastTx === "paid",
  };
}

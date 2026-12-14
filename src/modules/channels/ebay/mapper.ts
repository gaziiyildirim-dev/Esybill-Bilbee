import { z } from "zod";
import { decimalToCents } from "../../invoicing/decimal";
import type { UnifiedOrder } from "../types";

const Val = z.object({ value: z.string(), currency: z.string().optional() }).nullish();
const EbayOrder = z.object({
  orderId: z.string(),
  creationDate: z.string(),
  orderPaymentStatus: z.string().optional(),
  buyer: z.object({ username: z.string().nullish(), buyerRegistrationAddress: z.object({ fullName: z.string().nullish(), email: z.string().nullish() }).nullish() }).nullish(),
  pricingSummary: z.object({ total: Val, deliveryCost: Val }).nullish(),
  fulfillmentStartInstructions: z.array(z.object({
    shippingStep: z.object({
      shipTo: z.object({
        fullName: z.string().nullish(), email: z.string().nullish(),
        contactAddress: z.object({ addressLine1: z.string().nullish(), addressLine2: z.string().nullish(), city: z.string().nullish(), postalCode: z.string().nullish(), countryCode: z.string().nullish() }).nullish(),
      }).nullish(),
    }).nullish(),
  })).default([]),
  lineItems: z.array(z.object({
    sku: z.string().nullish(), title: z.string(), quantity: z.number().int(),
    lineItemCost: Val, total: Val,
    taxes: z.array(z.object({ amount: Val })).default([]),
  })),
});

/** eBay Sell Fulfillment API getOrder(s). Hinweis (UNVERIFIZIERT live): lineItemCost = Stückpreis; MwSt-Satz wird aus taxes/total abgeleitet, sonst 19 %. */
export function ebayOrderToUnified(raw: unknown): UnifiedOrder {
  const o = EbayOrder.parse(raw);
  const st = o.fulfillmentStartInstructions[0]?.shippingStep?.shipTo;
  const ca = st?.contactAddress;
  const addr = { line1: ca?.addressLine1 ?? "", line2: ca?.addressLine2 ?? undefined, city: ca?.city ?? "", postalCode: ca?.postalCode ?? "", country: (ca?.countryCode ?? "").toUpperCase() };
  const cents = (v: z.infer<typeof Val>) => (v ? decimalToCents(v.value) : 0);
  return {
    channelType: "EBAY",
    externalId: o.orderId,
    placedAt: new Date(o.creationDate),
    currency: o.pricingSummary?.total?.currency ?? "EUR",
    customer: { name: st?.fullName || o.buyer?.buyerRegistrationAddress?.fullName || o.buyer?.username || "eBay-Kunde", email: st?.email ?? o.buyer?.buyerRegistrationAddress?.email ?? undefined },
    billingAddress: addr, shippingAddress: addr,
    items: o.lineItems.map((li) => {
      const gross = cents(li.total) || cents(li.lineItemCost) * li.quantity;
      const tax = li.taxes.reduce((s, t) => s + cents(t.amount), 0);
      const net = gross - tax;
      return { sku: li.sku ?? "", name: li.title, quantity: li.quantity, unitGrossCents: Math.round(gross / li.quantity), taxRateBp: tax > 0 && net > 0 ? Math.round(((tax / net) * 10000) / 50) * 50 : 1900 };
    }),
    shippingCents: cents(o.pricingSummary?.deliveryCost),
    totalCents: cents(o.pricingSummary?.total),
    paid: o.orderPaymentStatus === "PAID",
  };
}

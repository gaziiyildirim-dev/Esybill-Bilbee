import { z } from "zod";
import type { UnifiedOrder } from "../types";
import { centsOf, joinName } from "../common";

const Money = z.object({ amount: z.number(), currency: z.string().nullish() });
const Addr = z.object({
  firstName: z.string().nullish(), lastName: z.string().nullish(), street: z.string().nullish(), houseNumber: z.string().nullish(),
  addition: z.string().nullish(), city: z.string().nullish(), zipCode: z.string().nullish(), countryCode: z.string().nullish(),
}).nullish();
const OttoOrder = z.object({
  salesOrderId: z.string(), orderNumber: z.string().nullish(), orderDate: z.string(),
  invoiceAddress: Addr, deliveryAddress: Addr,
  lineItems: z.array(z.object({
    sku: z.string().nullish(), productTitle: z.string().nullish(), ean: z.string().nullish(),
    itemValueGrossPrice: Money.nullish(), vatRate: z.number().nullish(),
    fulfillmentStatus: z.string().nullish(),
  })).default([]),
  initialDeliveryFees: z.array(z.object({ deliveryFeeAmount: Money.nullish() })).nullish(),
});
const toAddr = (a: z.infer<typeof Addr>) => ({ line1: joinName(a?.street, a?.houseNumber), line2: a?.addition ?? undefined, city: a?.city ?? "", postalCode: a?.zipCode ?? "", country: (a?.countryCode ?? "").toUpperCase() });

/** OTTO Market /v4/orders. Jede lineItem = 1 Stück (OTTO listet Stücke einzeln); gleiche SKU/Preis werden zusammengefasst. UNVERIFIZIERT gegen Live-Konto. */
export function ottoOrderToUnified(raw: unknown): UnifiedOrder {
  const o = OttoOrder.parse(raw);
  const live = o.lineItems.filter((l) => (l.fulfillmentStatus ?? "").toUpperCase() !== "CANCELLED_BY_MARKETPLACE" && (l.fulfillmentStatus ?? "").toUpperCase() !== "CANCELLED_BY_PARTNER");
  const lines = new Map<string, { sku: string; name: string; quantity: number; unitGrossCents: number; taxRateBp: number }>();
  for (const l of live) {
    const sku = l.sku ?? l.ean ?? "", cents = centsOf(l.itemValueGrossPrice?.amount ?? 0), key = `${sku}|${cents}`;
    const e = lines.get(key);
    if (e) e.quantity++;
    else lines.set(key, { sku, name: l.productTitle ?? sku, quantity: 1, unitGrossCents: cents, taxRateBp: Math.round((l.vatRate ?? 19) * (l.vatRate != null && l.vatRate < 1 ? 10000 : 100)) });
  }
  const items = [...lines.values()];
  const shippingCents = centsOf((o.initialDeliveryFees ?? []).reduce((s, f) => s + (f.deliveryFeeAmount?.amount ?? 0), 0));
  const inv = o.invoiceAddress, del = o.deliveryAddress ?? inv;
  return {
    channelType: "OTTO", externalId: o.salesOrderId, placedAt: new Date(o.orderDate), currency: live[0]?.itemValueGrossPrice?.currency ?? "EUR",
    customer: { name: joinName(inv?.firstName, inv?.lastName) || "OTTO-Kunde" },
    billingAddress: toAddr(inv), shippingAddress: toAddr(del), items, shippingCents,
    totalCents: items.reduce((s, i) => s + i.unitGrossCents * i.quantity, 0) + shippingCents, paid: true,
  };
}

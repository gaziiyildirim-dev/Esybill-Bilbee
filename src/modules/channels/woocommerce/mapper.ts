import { z } from "zod";
import { decimalToCents } from "../../invoicing/decimal";
import type { Address, UnifiedOrder } from "../types";

const Money = z.union([z.string(), z.number()]).transform((v) => String(v === "" ? "0" : v));
const Addr = z.object({
  first_name: z.string().nullish(), last_name: z.string().nullish(), company: z.string().nullish(),
  address_1: z.string().nullish(), address_2: z.string().nullish(), city: z.string().nullish(),
  postcode: z.string().nullish(), country: z.string().nullish(), email: z.string().nullish(),
}).nullish();

const WooOrder = z.object({
  id: z.union([z.number(), z.string()]),
  number: z.union([z.string(), z.number()]).optional(),
  status: z.string(),
  currency: z.string(),
  date_created_gmt: z.string().optional(),
  date_created: z.string().optional(),
  date_paid_gmt: z.string().nullish(),
  total: Money,
  shipping_total: Money.default("0"),
  shipping_tax: Money.default("0"),
  billing: Addr,
  shipping: Addr,
  meta_data: z.array(z.object({ key: z.string(), value: z.unknown() })).default([]),
  line_items: z.array(z.object({
    sku: z.string().nullish(), name: z.string(), quantity: z.number().int(),
    total: Money, total_tax: Money,
  })),
});

const fullName = (a: z.infer<typeof Addr>) => [a?.first_name, a?.last_name].filter(Boolean).join(" ");
const addr = (a: z.infer<typeof Addr>): Address => ({
  line1: a?.address_1 ?? "", line2: a?.address_2 || undefined, city: a?.city ?? "", postalCode: a?.postcode ?? "", country: (a?.country ?? "").toUpperCase(),
});
/** Vergi oranı: toplam vergi / net toplam → en yakın 50 baz puana yuvarlanır (7 %, 19 %, 5,5 % …). */
const rateBp = (net: number, tax: number) => (net === 0 ? 0 : Math.round(((tax / net) * 10000) / 50) * 50);

const VAT_KEYS = ["_billing_vat_id", "billing_vat_id", "_billing_eu_vat_number", "_vat_number", "vat_number", "_billing_vat"];

export function wooOrderToUnified(raw: unknown): UnifiedOrder {
  const o = WooOrder.parse(raw);
  const ship = o.shipping && (o.shipping.address_1 || o.shipping.city) ? o.shipping : o.billing;
  const vat = o.meta_data.map((m) => (VAT_KEYS.includes(m.key) && typeof m.value === "string" ? m.value.trim() : "")).find(Boolean);
  const shippingNet = decimalToCents(o.shipping_total), shippingTax = decimalToCents(o.shipping_tax);
  return {
    channelType: "WOOCOMMERCE",
    externalId: String(o.id),
    placedAt: new Date(o.date_created_gmt ? `${o.date_created_gmt}Z` : (o.date_created ?? Date.now())),
    currency: o.currency,
    customer: { name: fullName(ship) || fullName(o.billing) || "Unbekannt", email: o.billing?.email ?? undefined, company: o.billing?.company || ship?.company || undefined, vatId: vat },
    billingAddress: addr(o.billing ?? o.shipping), shippingAddress: addr(ship),
    items: o.line_items.map((li) => {
      const net = decimalToCents(li.total), tax = decimalToCents(li.total_tax);
      return { sku: li.sku ?? "", name: li.name, quantity: li.quantity, unitGrossCents: Math.round((net + tax) / li.quantity), taxRateBp: rateBp(net, tax) };
    }),
    shippingCents: shippingNet + shippingTax,
    totalCents: decimalToCents(o.total),
    paid: !!o.date_paid_gmt || o.status === "processing" || o.status === "completed",
  };
}

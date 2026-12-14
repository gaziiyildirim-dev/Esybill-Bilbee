import { z } from "zod";
import { decimalToCents } from "../../invoicing/decimal";
import type { Address, UnifiedOrder } from "../types";

const Addr = z
  .object({
    name: z.string().nullish(),
    company: z.string().nullish(),
    address1: z.string().nullish(),
    address2: z.string().nullish(),
    city: z.string().nullish(),
    zip: z.string().nullish(),
    country_code: z.string().nullish(),
  })
  .nullish();

const ShopifyOrder = z.object({
  id: z.union([z.number(), z.string()]),
  name: z.string(), // "#1001"
  created_at: z.string(),
  currency: z.string(),
  email: z.string().nullish(),
  financial_status: z.string().nullish(),
  taxes_included: z.boolean().default(true),
  total_price: z.string(),
  customer: z.object({ first_name: z.string().nullish(), last_name: z.string().nullish() }).nullish(),
  billing_address: Addr,
  shipping_address: Addr,
  shipping_lines: z.array(z.object({ discounted_price: z.string().nullish(), price: z.string() })).default([]),
  line_items: z.array(
    z.object({
      sku: z.string().nullish(),
      title: z.string(),
      quantity: z.number().int(),
      price: z.string(), // birim fiyat (taxes_included'a göre brüt ya da net)
      tax_lines: z.array(z.object({ rate: z.number() })).default([]),
    }),
  ),
});
export type ShopifyOrderPayload = z.infer<typeof ShopifyOrder>;

function addr(a: z.infer<typeof Addr>): Address {
  return {
    line1: a?.address1 ?? "",
    line2: a?.address2 ?? undefined,
    city: a?.city ?? "",
    postalCode: a?.zip ?? "",
    country: (a?.country_code ?? "").toUpperCase(),
  };
}

export function shopifyOrderToUnified(raw: unknown): UnifiedOrder {
  const o = ShopifyOrder.parse(raw);
  const ship = o.shipping_address ?? o.billing_address;
  const name =
    ship?.name ||
    [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") ||
    "Unbekannt";

  return {
    channelType: "SHOPIFY",
    externalId: String(o.id),
    placedAt: new Date(o.created_at),
    currency: o.currency,
    customer: {
      name,
      email: o.email ?? undefined,
      company: o.billing_address?.company ?? ship?.company ?? undefined,
    },
    billingAddress: addr(o.billing_address ?? o.shipping_address),
    shippingAddress: addr(ship),
    items: o.line_items.map((li) => {
      const rateBp = Math.round((li.tax_lines[0]?.rate ?? 0) * 10000);
      const price = decimalToCents(li.price);
      // taxes_included=false ise fiyat net → brüte çevir (birim bazında, half-up)
      const unitGrossCents = o.taxes_included ? price : Math.floor((price * (10000 + rateBp) + 5000) / 10000);
      return {
        sku: li.sku ?? "",
        name: li.title,
        quantity: li.quantity,
        unitGrossCents,
        taxRateBp: rateBp,
      };
    }),
    shippingCents: o.shipping_lines.reduce((s, l) => s + decimalToCents(l.discounted_price ?? l.price), 0),
    totalCents: decimalToCents(o.total_price),
    paid: o.financial_status === "paid",
  };
}

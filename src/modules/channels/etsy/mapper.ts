import { z } from "zod";
import type { UnifiedOrder } from "../types";
import { centsOf, joinName } from "../common";

const Money = z.object({ amount: z.number(), divisor: z.number().default(100), currency_code: z.string().nullish() });
const Receipt = z.object({
  receipt_id: z.union([z.number(), z.string()]).transform(String),
  create_timestamp: z.number(), name: z.string().nullish(), buyer_email: z.string().nullish(),
  first_line: z.string().nullish(), second_line: z.string().nullish(), city: z.string().nullish(), zip: z.string().nullish(), country_iso: z.string().nullish(),
  is_paid: z.boolean().nullish(), status: z.string().nullish(),
  total_shipping_cost: Money.nullish(),
  transactions: z.array(z.object({ title: z.string().nullish(), sku: z.string().nullish(), quantity: z.number().int(), price: Money, listing_id: z.number().nullish() })).default([]),
});
const money = (m: z.infer<typeof Money> | null | undefined) => (m ? centsOf(m.amount / (m.divisor || 100)) : 0);

/** Etsy v3 Receipts. Etsy liefert keine Steuersätze je Position → `defaultTaxBp` (Standard 19 %) wird angewendet; Preise gelten als brutto.
 * Rechnungsadresse = Lieferadresse (Etsy gibt keine getrennte Rechnungsadresse). UNVERIFIZIERT gegen Live-Konto. */
export function etsyReceiptToUnified(raw: unknown, defaultTaxBp = 1900): UnifiedOrder {
  const r = Receipt.parse(raw);
  const addr = { line1: r.first_line ?? "", line2: r.second_line || undefined, city: r.city ?? "", postalCode: r.zip ?? "", country: (r.country_iso ?? "").toUpperCase() };
  const items = r.transactions.map((t) => ({ sku: t.sku || `etsy-${t.listing_id ?? "x"}`, name: t.title ?? "Etsy", quantity: t.quantity, unitGrossCents: money(t.price), taxRateBp: defaultTaxBp }));
  const shippingCents = money(r.total_shipping_cost);
  return {
    channelType: "ETSY", externalId: r.receipt_id, placedAt: new Date(r.create_timestamp * 1000),
    currency: r.transactions[0]?.price.currency_code ?? "EUR",
    customer: { name: joinName(r.name) || "Etsy-Kunde", email: r.buyer_email ?? undefined },
    billingAddress: addr, shippingAddress: addr, items, shippingCents,
    totalCents: items.reduce((s, i) => s + i.unitGrossCents * i.quantity, 0) + shippingCents,
    paid: !!r.is_paid,
  };
}

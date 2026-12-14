import { z } from "zod";
import type { UnifiedOrder } from "../types";
import { centsOf, joinName, snapRateBp } from "../common";

const Addr = z.object({
  first_name: z.string().nullish(), last_name: z.string().nullish(), company_name: z.string().nullish(),
  street: z.string().nullish(), house_number: z.string().nullish(), additional_field: z.string().nullish(),
  postcode: z.string().nullish(), city: z.string().nullish(), country: z.string().nullish(),
}).nullish();
const Unit = z.object({
  id_order_unit: z.union([z.string(), z.number()]).transform(String),
  id_order: z.union([z.string(), z.number()]).transform(String),
  status: z.string().nullish(),
  seller_sku: z.string().nullish(), id_offer: z.union([z.string(), z.number()]).nullish(), ean: z.string().nullish(),
  price: z.number(), // Kaufland: Cent, brutto
  revenue_net: z.number().nullish(), shipping_price: z.number().nullish(),
  currency: z.string().nullish(), ts_created_iso: z.string(),
  product: z.object({ title: z.string().nullish() }).nullish(),
  order: z.object({
    buyer: z.object({ email: z.string().nullish() }).nullish(),
    billing_address: Addr, shipping_address: Addr,
  }).nullish(),
});
export type KauflandUnit = z.infer<typeof Unit>;

const toAddr = (a: z.infer<typeof Addr>) => ({ line1: joinName(a?.street, a?.house_number), line2: a?.additional_field ?? undefined, city: a?.city ?? "", postalCode: a?.postcode ?? "", country: (a?.country ?? "").toUpperCase() });
const IGNORE = new Set(["cancelled", "returned"]);

/** Kaufland Seller API /order-units → Bestellungen (nach id_order gruppiert). Stornierte/retournierte Positionen entfallen. UNVERIFIZIERT gegen Live-Konto. */
export function kauflandUnitsToUnified(raw: unknown[]): UnifiedOrder[] {
  const units = raw.map((u) => Unit.parse(u)).filter((u) => !IGNORE.has((u.status ?? "").toLowerCase()));
  const groups = new Map<string, KauflandUnit[]>();
  for (const u of units) groups.set(u.id_order, [...(groups.get(u.id_order) ?? []), u]);
  return [...groups.entries()].map(([id, us]) => {
    const first = us[0]!;
    const o = first.order;
    // Gleiche SKU/Preis-Positionen zusammenfassen (Kaufland liefert je Stück eine Unit).
    const lines = new Map<string, { sku: string; name: string; quantity: number; unitGrossCents: number; taxRateBp: number }>();
    for (const u of us) {
      const sku = u.seller_sku ?? (u.id_offer != null ? String(u.id_offer) : u.ean ?? "");
      const key = `${sku}|${u.price}`;
      const l = lines.get(key);
      if (l) l.quantity++;
      else lines.set(key, { sku, name: u.product?.title ?? sku, quantity: 1, unitGrossCents: Math.round(u.price), taxRateBp: snapRateBp(u.price, u.revenue_net) });
    }
    const items = [...lines.values()];
    const shippingCents = Math.round(us.reduce((s, u) => s + (u.shipping_price ?? 0), 0));
    const b = o?.billing_address, ship = o?.shipping_address ?? b;
    return {
      channelType: "KAUFLAND" as const, externalId: id, placedAt: new Date(first.ts_created_iso), currency: first.currency ?? "EUR",
      customer: { name: joinName(b?.first_name, b?.last_name) || "Kaufland-Kunde", email: o?.buyer?.email ?? undefined, company: b?.company_name ?? undefined },
      billingAddress: toAddr(b), shippingAddress: toAddr(ship),
      items, shippingCents,
      totalCents: items.reduce((s, i) => s + i.unitGrossCents * i.quantity, 0) + shippingCents,
      paid: true, // Kaufland zahlt an den Händler aus; Kundenzahlung liegt beim Marktplatz
    };
  });
}

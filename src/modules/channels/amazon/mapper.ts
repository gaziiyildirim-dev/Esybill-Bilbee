import { z } from "zod";
import { decimalToCents } from "../../invoicing/decimal";
import type { UnifiedOrder } from "../types";

const Amt = z.object({ Amount: z.string(), CurrencyCode: z.string().optional() }).nullish();
const Order = z.object({
  AmazonOrderId: z.string(),
  PurchaseDate: z.string(),
  OrderStatus: z.string().optional(),
  OrderTotal: Amt,
  BuyerInfo: z.object({ BuyerEmail: z.string().nullish(), BuyerName: z.string().nullish() }).nullish(),
  ShippingAddress: z.object({
    Name: z.string().nullish(), AddressLine1: z.string().nullish(), AddressLine2: z.string().nullish(), City: z.string().nullish(),
    PostalCode: z.string().nullish(), CountryCode: z.string().nullish(),
  }).nullish(),
});
const Item = z.object({
  SellerSKU: z.string().nullish(), Title: z.string().nullish(), QuantityOrdered: z.number().int(),
  ItemPrice: Amt, ItemTax: Amt, ShippingPrice: Amt, ShippingTax: Amt, PromotionDiscount: Amt, ShippingDiscount: Amt,
});
export const AmazonOrderBundle = z.object({ order: Order, items: z.array(Item) });

/**
 * Amazon Orders API v0 (getOrder + getOrderItems). Amazon-Preise sind in DE brutto; ItemPrice = Zeilensumme (Menge × Stückpreis) inkl. MwSt.
 * ItemTax liefert den MwSt-Betrag → Satz = Steuer/(Brutto − Steuer), auf 50 bp gerundet.
 * Erwartung (UNVERIFIZIERT gegen Live-API): PII-Felder erfordern Restricted Data Token.
 */
export function amazonOrderToUnified(raw: unknown): UnifiedOrder {
  const { order: o, items } = AmazonOrderBundle.parse(raw);
  const a = o.ShippingAddress;
  const addr = { line1: a?.AddressLine1 ?? "", line2: a?.AddressLine2 ?? undefined, city: a?.City ?? "", postalCode: a?.PostalCode ?? "", country: (a?.CountryCode ?? "").toUpperCase() };
  const cents = (x: z.infer<typeof Amt>) => (x ? decimalToCents(x.Amount) : 0);
  return {
    channelType: "AMAZON",
    externalId: o.AmazonOrderId,
    placedAt: new Date(o.PurchaseDate),
    currency: o.OrderTotal?.CurrencyCode ?? "EUR",
    customer: { name: a?.Name || o.BuyerInfo?.BuyerName || "Amazon-Kunde", email: o.BuyerInfo?.BuyerEmail ?? undefined },
    billingAddress: addr, shippingAddress: addr,
    items: items.map((it) => {
      const gross = cents(it.ItemPrice) - cents(it.PromotionDiscount), tax = cents(it.ItemTax);
      const net = gross - tax;
      return {
        sku: it.SellerSKU ?? "", name: it.Title ?? it.SellerSKU ?? "Artikel", quantity: it.QuantityOrdered,
        unitGrossCents: Math.round(gross / it.QuantityOrdered), taxRateBp: net > 0 ? Math.round(((tax / net) * 10000) / 50) * 50 : 0,
      };
    }),
    shippingCents: items.reduce((s, it) => s + cents(it.ShippingPrice) - cents(it.ShippingDiscount), 0),
    totalCents: cents(o.OrderTotal),
    paid: o.OrderStatus !== "Pending" && o.OrderStatus !== "Canceled",
  };
}

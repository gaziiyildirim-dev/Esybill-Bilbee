import { prismaBase } from "../core/tenant-db";
import { computeMargin, type MarginOrder } from "./margin";

/** Dönem raporu: iptal/iade siparişler hariç. Maliyet: Product.costCents, yoksa en ucuz tedarikçi fiyatı. */
export async function marginReport(a: { tenantId: string; from: Date; to: Date }) {
  const orders = await prismaBase.order.findMany({
    where: { tenantId: a.tenantId, currency: "EUR", placedAt: { gte: a.from, lt: a.to }, status: { notIn: ["CANCELLED", "RETURNED"] } },
    include: { items: true, shipments: { select: { costCents: true } } }, take: 5000, orderBy: { placedAt: "desc" },
  });
  const skus = [...new Set(orders.flatMap((o) => o.items.map((i) => i.sku)))];
  const products = skus.length ? await prismaBase.product.findMany({ where: { tenantId: a.tenantId, sku: { in: skus } }, select: { id: true, sku: true, costCents: true } }) : [];
  const sup = products.length ? await prismaBase.supplierProduct.findMany({ where: { tenantId: a.tenantId, productId: { in: products.map((p) => p.id) } }, select: { productId: true, priceCents: true } }) : [];
  const cheapest = new Map<string, number>();
  for (const s of sup) cheapest.set(s.productId, Math.min(cheapest.get(s.productId) ?? Infinity, s.priceCents));
  const cost = new Map<string, number>();
  for (const p of products) { const c = p.costCents ?? cheapest.get(p.id); if (c !== undefined) cost.set(p.sku, c); }
  const mo: MarginOrder[] = orders.map((o) => ({
    items: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitGrossCents: i.unitPriceCents, taxRateBp: i.taxRateBp })),
    shippingCents: o.shippingCents, shippingCostCents: o.shipments.reduce((s, x) => s + (x.costCents ?? 0), 0), channelFeesCents: o.channelFeesCents,
  }));
  return { ...computeMargin(mo, cost), truncated: orders.length >= 5000 };
}

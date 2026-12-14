import { randomBytes } from "node:crypto";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";
import { reserve } from "../stock/stock-service";
import { resolveUnitPrice, taxRateBpFor } from "../pricing/price";
import { emitEvent } from "../webhooks/service";

export const MAX_LINES = 30;

/** Elle (telefon/e-posta/B2B) sipariş: mevcut müşteri + SKU/adet; birim fiyat müşterinin fiyat grubundan sunucuda hesaplanır (istemciden fiyat KABUL EDİLMEZ).
 *  Stok kanal siparişleriyle aynı yoldan rezerve edilir (aşırı satış politikası aynı). */
export async function createManualOrder(a: { tenantId: string; actorId: string; actor: ActorLike; customerId: string; lines: { sku: string; quantity: number }[]; shippingCents?: number; paid?: boolean; now?: Date }) {
  assertCan(a.actor, "orders:write");
  const now = a.now ?? new Date();
  const shipping = a.shippingCents ?? 0;
  if (!Number.isInteger(shipping) || shipping < 0 || shipping > 1_000_000) throw new AppError("manual_shipping");
  const merged = new Map<string, number>();
  for (const l of a.lines) {
    const sku = l.sku.trim();
    if (!sku) continue;
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 100000) throw new AppError("manual_qty");
    merged.set(sku, (merged.get(sku) ?? 0) + l.quantity);
  }
  if (!merged.size || merged.size > MAX_LINES) throw new AppError("manual_lines");

  const created = await prismaBase.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { id: a.customerId, tenantId: a.tenantId } });
    if (!customer) throw new AppError("not_found");
    const warehouse = await tx.warehouse.findFirst({ where: { tenantId: a.tenantId, isDefault: true } });
    if (!warehouse) throw new AppError("no_warehouse");
    const products = await tx.product.findMany({ where: { tenantId: a.tenantId, sku: { in: [...merged.keys()] } } });
    const bySku = new Map(products.map((p) => [p.sku, p]));
    for (const sku of merged.keys()) { const p = bySku.get(sku); if (!p || !p.active) throw new AppError("manual_sku", { sku }); }
    const group = customer.priceGroupId ? await tx.priceGroup.findFirst({ where: { id: customer.priceGroupId, tenantId: a.tenantId } }) : null;
    const tiers = group ? await tx.priceTier.findMany({ where: { tenantId: a.tenantId, groupId: group.id } }) : [];

    const items = [...merged].map(([sku, quantity]) => {
      const p = bySku.get(sku)!;
      const price = resolveUnitPrice({ baseCents: p.priceCents, discountBp: group?.discountBp, tiers: tiers.filter((t) => t.productId === p.id), qty: quantity });
      return { productId: p.id, sku, name: p.name, quantity, unitPriceCents: price.priceCents, taxRateBp: taxRateBpFor(p.taxClass) };
    });
    const total = items.reduce((s, i) => s + i.quantity * i.unitPriceCents, 0) + shipping;

    let channel = await tx.channel.findFirst({ where: { tenantId: a.tenantId, type: "MANUAL" } });
    if (!channel) channel = await tx.channel.create({ data: { tenantId: a.tenantId, type: "MANUAL", name: "Manuell" } });
    const ymd = now.toISOString().slice(2, 10).replace(/-/g, "");
    const orderNumber = `MAN-${ymd}-${randomBytes(3).toString("hex").toUpperCase()}`; // tenant içinde tekil kısıt çakışmayı yakalar
    const order = await tx.order.create({
      data: {
        tenantId: a.tenantId, channelId: channel.id, externalId: orderNumber, orderNumber, customerId: customer.id, currency: "EUR",
        shippingCents: shipping, totalCents: total, paymentStatus: a.paid ? "PAID" : "PENDING",
        shippingAddress: (customer.shippingAddress ?? customer.billingAddress) as object, placedAt: now,
        items: { create: items },
      },
    });
    const affectedSkus: string[] = [];
    for (const i of items) { await reserve(tx, { tenantId: a.tenantId, productId: i.productId, warehouseId: warehouse.id, quantity: i.quantity, orderId: order.id }); affectedSkus.push(i.sku); }
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "order.manual", entity: "Order", entityId: order.id, payload: { orderNumber, customerId: customer.id, lines: items.length, totalCents: total, priceGroup: group?.name ?? null } });
    return { orderId: order.id, orderNumber, totalCents: total, affectedSkus };
  });
  await emitEvent({ tenantId: a.tenantId, type: "order.created", entityId: created.orderId, data: { orderId: created.orderId, externalId: created.orderNumber, totalCents: created.totalCents, currency: "EUR" } });
  return created;
}

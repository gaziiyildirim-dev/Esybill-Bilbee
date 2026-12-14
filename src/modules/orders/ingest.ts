import { AppError } from "../core/errors";
import { prismaBase } from "../core/tenant-db";
import type { UnifiedOrder } from "../channels/types";
import { emitEvent } from "../webhooks/service";
import { reserve } from "../stock/stock-service";

/**
 * UnifiedOrder → DB: müşteri, sipariş, kalemler, stok rezervasyonu; tek transaction.
 * Idempotent: (tenantId, channelId, externalId) zaten varsa mevcut siparişi döner.
 */
export async function ingestOrder(args: { tenantId: string; channelId: string; order: UnifiedOrder }) {
  const r = await ingestOrderTx(args);
  if (r.created) await emitEvent({ tenantId: args.tenantId, type: "order.created", entityId: r.orderId, data: { orderId: r.orderId, externalId: args.order.externalId, totalCents: args.order.totalCents, currency: args.order.currency } });
  return r;
}

async function ingestOrderTx(args: { tenantId: string; channelId: string; order: UnifiedOrder }) {
  const { tenantId, channelId, order } = args;

  return prismaBase.$transaction(async (tx) => {
    const existing = await tx.order.findFirst({ where: { tenantId, channelId, externalId: order.externalId } });
    if (existing) return { orderId: existing.id, created: false, affectedSkus: [] as string[] };

    const warehouse = await tx.warehouse.findFirst({ where: { tenantId, isDefault: true } });
    if (!warehouse) throw new AppError("no_warehouse");

    const customer = await tx.customer.create({
      data: {
        tenantId,
        name: order.customer.name,
        email: order.customer.email,
        company: order.customer.company,
        vatId: order.customer.vatId,
        billingAddress: order.billingAddress as object,
        shippingAddress: order.shippingAddress as object,
      },
    });

    const skus = order.items.map((i) => i.sku).filter(Boolean);
    const products = await tx.product.findMany({ where: { tenantId, sku: { in: skus } } });
    const bySku = new Map(products.map((p) => [p.sku, p]));

    // Sipariş numarası: kanal + dış id (tenant içinde tekil)
    const orderNumber = `${order.channelType.slice(0, 3)}-${order.externalId}`;
    const created = await tx.order.create({
      data: {
        tenantId,
        channelId,
        externalId: order.externalId,
        orderNumber,
        customerId: customer.id,
        currency: order.currency,
        shippingCents: order.shippingCents,
        totalCents: order.totalCents,
        paymentStatus: order.paid ? "PAID" : "PENDING",
        shippingAddress: order.shippingAddress as object,
        placedAt: order.placedAt,
        items: {
          create: order.items.map((i) => ({
            productId: bySku.get(i.sku)?.id ?? null,
            sku: i.sku,
            name: i.name,
            quantity: i.quantity,
            unitPriceCents: i.unitGrossCents,
            taxRateBp: i.taxRateBp,
          })),
        },
      },
    });

    const affectedSkus: string[] = [];
    for (const i of order.items) {
      const p = bySku.get(i.sku);
      if (!p) continue; // bilinmeyen SKU: stok işlenmez, panelde "eşleşmemiş ürün" uyarısı
      await reserve(tx, { tenantId, productId: p.id, warehouseId: warehouse.id, quantity: i.quantity, orderId: created.id });
      affectedSkus.push(i.sku);
    }
    return { orderId: created.id, created: true, affectedSkus };
  });
}

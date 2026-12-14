import { assertWarehouse, type WhScope } from "../core/scope";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";

export async function createWarehouse(a: { tenantId: string; actorId: string; name: string }) {
  const name = a.name.trim();
  if (!name || name.length > 60) throw new AppError("warehouse_name");
  if (await prismaBase.warehouse.findFirst({ where: { tenantId: a.tenantId, name: { equals: name, mode: "insensitive" } } })) throw new AppError("warehouse_exists");
  await prismaBase.$transaction(async (tx) => {
    const w = await tx.warehouse.create({ data: { tenantId: a.tenantId, name, isDefault: false } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "warehouse.create", entity: "Warehouse", entityId: w.id, payload: { name } });
  });
}

/** Standart depo: siparişler buradan rezerve edilir/sevk edilir. Her zaman tam olarak bir tane. */
export async function setDefaultWarehouse(a: { tenantId: string; actorId: string; id: string }) {
  const w = await prismaBase.warehouse.findFirst({ where: { id: a.id, tenantId: a.tenantId } });
  if (!w) throw new AppError("not_found");
  await prismaBase.$transaction(async (tx) => {
    await tx.warehouse.updateMany({ where: { tenantId: a.tenantId, isDefault: true }, data: { isDefault: false } });
    await tx.warehouse.updateMany({ where: { id: w.id, tenantId: a.tenantId }, data: { isDefault: true } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "warehouse.default", entity: "Warehouse", entityId: w.id, payload: { name: w.name } });
  });
}

/** Depolar arası transfer. Yalnızca serbest (rezerve olmayan) stok taşınır. Kilitler id sırasıyla alınır (kilitlenme önlemi). */
export async function transferStock(a: { tenantId: string; actorId: string; sku: string; fromId: string; toId: string; quantity: number; scope: WhScope }) {
  assertWarehouse(a.scope, a.fromId); assertWarehouse(a.scope, a.toId);
  if (!Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > 1_000_000) throw new AppError("qty_invalid");
  if (a.fromId === a.toId) throw new AppError("transfer_same");
  const [product, whs] = await Promise.all([
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.sku } }),
    prismaBase.warehouse.findMany({ where: { tenantId: a.tenantId, id: { in: [a.fromId, a.toId] } } }),
  ]);
  if (!product || whs.length !== 2) throw new AppError("not_found");
  await prismaBase.$transaction(async (tx) => {
    for (const warehouseId of [a.fromId, a.toId].sort()) {
      await tx.stockLevel.upsert({ where: { productId_warehouseId: { productId: product.id, warehouseId } }, update: {}, create: { tenantId: a.tenantId, productId: product.id, warehouseId } });
      await tx.$queryRaw`SELECT id FROM "StockLevel" WHERE "tenantId" = ${a.tenantId} AND "productId" = ${product.id} AND "warehouseId" = ${warehouseId} FOR UPDATE`;
    }
    const from = await tx.stockLevel.findFirstOrThrow({ where: { tenantId: a.tenantId, productId: product.id, warehouseId: a.fromId } });
    if (from.onHand - from.reserved < a.quantity) throw new AppError("transfer_insufficient", { available: Math.max(0, from.onHand - from.reserved) });
    await tx.stockLevel.update({ where: { id: from.id }, data: { onHand: { decrement: a.quantity }, version: { increment: 1 } } });
    await tx.stockLevel.update({ where: { productId_warehouseId: { productId: product.id, warehouseId: a.toId } }, data: { onHand: { increment: a.quantity }, version: { increment: 1 } } });
    const note = `transfer ${a.fromId}->${a.toId}`;
    await tx.stockMovement.create({ data: { tenantId: a.tenantId, productId: product.id, warehouseId: a.fromId, type: "ADJUST", quantity: -a.quantity, note } });
    await tx.stockMovement.create({ data: { tenantId: a.tenantId, productId: product.id, warehouseId: a.toId, type: "ADJUST", quantity: a.quantity, note } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "stock.transfer", entity: "Product", entityId: product.id, payload: { from: a.fromId, to: a.toId, quantity: a.quantity } });
  });
}

/** Wareneingang per SKU (Standardlager, sonst angegebenes Lager). */
export async function receiveStockBySku(a: { tenantId: string; actorId: string; sku: string; quantity: number; warehouseId?: string; scope: WhScope }) {
  if (!Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > 1_000_000) throw new AppError("qty_invalid");
  const product = await prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.sku } });
  if (!product) throw new AppError("not_found");
  await prismaBase.$transaction(async (tx) => {
    const wh = await tx.warehouse.findFirst({ where: { tenantId: a.tenantId, ...(a.warehouseId ? { id: a.warehouseId } : { isDefault: true }) } });
    if (!wh) throw new AppError("not_found");
    assertWarehouse(a.scope, wh.id);
    await tx.stockLevel.upsert({ where: { productId_warehouseId: { productId: product.id, warehouseId: wh.id } }, update: { onHand: { increment: a.quantity }, version: { increment: 1 } }, create: { tenantId: a.tenantId, productId: product.id, warehouseId: wh.id, onHand: a.quantity } });
    await tx.stockMovement.create({ data: { tenantId: a.tenantId, productId: product.id, warehouseId: wh.id, type: "RECEIVE", quantity: a.quantity } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "stock.receive", entity: "Product", entityId: product.id, payload: { warehouseId: wh.id, quantity: a.quantity } });
  });
}

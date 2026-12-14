import type { Prisma } from "@prisma/client";

/**
 * Stok hareketleri. available = onHand - reserved.
 * İSTİSNA (CLAUDE.md kural 2): satır kilidi gereken işlemlerde prismaBase transaction kullanılır;
 * bu dosyadaki HER sorgu tenantId'yi açıkça içermelidir.
 * Aşırı satış politikası: sipariş reddedilmez; rezervasyon yapılır, available negatife düşebilir
 * ve panelde "stok yetersiz" uyarısı çıkar.
 */
type Tx = Prisma.TransactionClient;
type A = { tenantId: string; productId: string; warehouseId: string; quantity: number; orderId: string };

/** Set-Produkt → Komponenten (Menge × Bestellmenge); normales Produkt → sich selbst. Einstufig (Komponenten sind nie selbst Sets, siehe Anlage). */
export async function expandBundle(tx: Tx, tenantId: string, productId: string, quantity: number) {
  const comps = await tx.bundleComponent.findMany({ where: { tenantId, bundleId: productId } });
  return comps.length ? comps.map((c) => ({ productId: c.componentId, quantity: c.quantity * quantity })) : [{ productId, quantity }];
}
const each = async (tx: Tx, a: A, fn: (tx: Tx, a: A) => Promise<unknown>) => {
  let last: unknown;
  for (const part of await expandBundle(tx, a.tenantId, a.productId, a.quantity)) last = await fn(tx, { ...a, ...part });
  return last as number | undefined;
};
export const reserve = (tx: Tx, a: A) => each(tx, a, reserveOne);
export const shipReserved = (tx: Tx, a: A) => each(tx, a, shipReservedOne);
export const releaseReserved = (tx: Tx, a: A) => each(tx, a, releaseReservedOne);
export const returnToStock = (tx: Tx, a: A) => each(tx, a, returnToStockOne);

/** Set-Bestand = min over Komponenten ⌊verfügbar / Menge⌋, nie negativ. */
export function bundleAvailable(parts: { available: number; quantity: number }[]): number {
  if (!parts.length) return 0;
  return Math.max(0, Math.min(...parts.map((p) => Math.floor(p.available / p.quantity))));
}

async function lockLevel(tx: Tx, tenantId: string, productId: string, warehouseId: string) {
  await tx.stockLevel.upsert({
    where: { productId_warehouseId: { productId, warehouseId } },
    update: {},
    create: { tenantId, productId, warehouseId },
  });
  await tx.$queryRaw`SELECT id FROM "StockLevel"
    WHERE "tenantId" = ${tenantId} AND "productId" = ${productId} AND "warehouseId" = ${warehouseId} FOR UPDATE`;
}

async function reserveOne(tx: Tx, a: A) {
  await lockLevel(tx, a.tenantId, a.productId, a.warehouseId);
  const lvl = await tx.stockLevel.update({
    where: { productId_warehouseId: { productId: a.productId, warehouseId: a.warehouseId } },
    data: { reserved: { increment: a.quantity }, version: { increment: 1 } },
  });
  await tx.stockMovement.create({
    data: { tenantId: a.tenantId, productId: a.productId, warehouseId: a.warehouseId, type: "RESERVE", quantity: a.quantity, orderId: a.orderId },
  });
  return lvl.onHand - lvl.reserved; // yeni available
}

/** Etiket basılınca: fiziksel stok ve rezerve birlikte düşer. */
async function shipReservedOne(tx: Tx, a: A) {
  await lockLevel(tx, a.tenantId, a.productId, a.warehouseId);
  const lvl = await tx.stockLevel.update({
    where: { productId_warehouseId: { productId: a.productId, warehouseId: a.warehouseId } },
    data: { onHand: { decrement: a.quantity }, reserved: { decrement: a.quantity }, version: { increment: 1 } },
  });
  await tx.stockMovement.create({
    data: { tenantId: a.tenantId, productId: a.productId, warehouseId: a.warehouseId, type: "SHIP", quantity: a.quantity, orderId: a.orderId },
  });
  return lvl.onHand - lvl.reserved;
}

async function releaseReservedOne(tx: Tx, a: A) {
  await lockLevel(tx, a.tenantId, a.productId, a.warehouseId);
  await tx.stockLevel.update({
    where: { productId_warehouseId: { productId: a.productId, warehouseId: a.warehouseId } },
    data: { reserved: { decrement: a.quantity }, version: { increment: 1 } },
  });
  await tx.stockMovement.create({
    data: { tenantId: a.tenantId, productId: a.productId, warehouseId: a.warehouseId, type: "RELEASE", quantity: a.quantity, orderId: a.orderId },
  });
}

/** İade depoya girer: fiziksel stok artar (rezerve değişmez). */
async function returnToStockOne(tx: Tx, a: A) {
  await lockLevel(tx, a.tenantId, a.productId, a.warehouseId);
  await tx.stockLevel.update({
    where: { productId_warehouseId: { productId: a.productId, warehouseId: a.warehouseId } },
    data: { onHand: { increment: a.quantity }, version: { increment: 1 } },
  });
  await tx.stockMovement.create({
    data: { tenantId: a.tenantId, productId: a.productId, warehouseId: a.warehouseId, type: "RETURN", quantity: a.quantity, orderId: a.orderId },
  });
}

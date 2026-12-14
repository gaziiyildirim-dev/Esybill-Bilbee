import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";
import { assertWarehouse, type WhScope } from "../core/scope";

type Who = { tenantId: string; actorId: string; actor: ActorLike; scope: WhScope };
export const MAX_COUNT_LINES = 2000;
const MAX_QTY = 1_000_000;

/** Sayım başlat: depodaki tüm aktif (set olmayan) ürünler için beklenen stok anlık görüntülenir. Depo başına tek açık sayım. */
export async function startCount(a: Who & { warehouseId: string }) {
  assertCan(a.actor, "stock:write");
  assertWarehouse(a.scope, a.warehouseId);
  return prismaBase.$transaction(async (tx) => {
    if (!(await tx.warehouse.findFirst({ where: { id: a.warehouseId, tenantId: a.tenantId } }))) throw new AppError("not_found");
    if (await tx.stockCount.findFirst({ where: { tenantId: a.tenantId, warehouseId: a.warehouseId, status: "OPEN" } })) throw new AppError("count_open");
    const bundles = new Set((await tx.bundleComponent.findMany({ where: { tenantId: a.tenantId }, select: { bundleId: true }, take: 5000 })).map((b) => b.bundleId));
    const products = (await tx.product.findMany({ where: { tenantId: a.tenantId, active: true }, orderBy: { sku: "asc" }, take: MAX_COUNT_LINES + 1, select: { id: true } })).filter((p) => !bundles.has(p.id));
    if (!products.length) throw new AppError("count_empty");
    if (products.length > MAX_COUNT_LINES) throw new AppError("count_big");
    const levels = await tx.stockLevel.findMany({ where: { tenantId: a.tenantId, warehouseId: a.warehouseId }, take: 10000 });
    const onHand = new Map(levels.map((l) => [l.productId, l.onHand]));
    const c = await tx.stockCount.create({ data: { tenantId: a.tenantId, warehouseId: a.warehouseId, createdById: a.actorId } });
    for (const p of products) await tx.stockCountLine.create({ data: { tenantId: a.tenantId, countId: c.id, productId: p.id, expected: onHand.get(p.id) ?? 0 } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "stockcount.start", entity: "StockCount", entityId: c.id, payload: { warehouseId: a.warehouseId, lines: products.length } });
    return c.id;
  }, { timeout: 30_000 });
}

async function openCount(tx: typeof prismaBase, a: Who, countId: string) {
  const c = await tx.stockCount.findFirst({ where: { id: countId, tenantId: a.tenantId } });
  if (!c) throw new AppError("not_found");
  assertWarehouse(a.scope, c.warehouseId);
  if (c.status !== "OPEN") throw new AppError("count_closed");
  return c;
}

/** Sayılan değerleri kaydet (null/boş = sayılmadı). */
export async function saveCounts(a: Who & { countId: string; entries: { productId: string; counted: number | null }[] }) {
  assertCan(a.actor, "stock:write");
  for (const e of a.entries) if (e.counted !== null && (!Number.isInteger(e.counted) || e.counted < 0 || e.counted > MAX_QTY)) throw new AppError("count_value");
  await prismaBase.$transaction(async (tx) => {
    await openCount(tx as never, a, a.countId);
    for (const e of a.entries) await tx.stockCountLine.updateMany({ where: { countId: a.countId, tenantId: a.tenantId, productId: e.productId }, data: { counted: e.counted } });
  }, { timeout: 30_000 });
}

/** Uygula: yalnızca sayılan satırlar; sayılan değer mutlak stok olur, fark ADJUST hareketi olarak yazılır. Durum OPEN→APPLIED atomik sahiplenmeyle bir kez çalışır. */
export async function applyCount(a: Who & { countId: string }) {
  assertCan(a.actor, "stock:write");
  return prismaBase.$transaction(async (tx) => {
    const c = await openCount(tx as never, a, a.countId);
    const claim = await tx.stockCount.updateMany({ where: { id: c.id, tenantId: a.tenantId, status: "OPEN" }, data: { status: "APPLIED", appliedAt: new Date() } });
    if (!claim.count) throw new AppError("count_closed");
    const lines = (await tx.stockCountLine.findMany({ where: { countId: c.id, tenantId: a.tenantId }, take: MAX_COUNT_LINES + 1 })).filter((l) => l.counted !== null);
    const products = await tx.product.findMany({ where: { tenantId: a.tenantId, id: { in: lines.map((l) => l.productId) } }, select: { id: true, sku: true } });
    const sku = new Map(products.map((p) => [p.id, p.sku]));
    let changed = 0, net = 0, abs = 0;
    const affectedSkus: string[] = [];
    for (const l of lines.sort((x, y) => (x.productId < y.productId ? -1 : 1))) {
      await tx.stockLevel.upsert({ where: { productId_warehouseId: { productId: l.productId, warehouseId: c.warehouseId } }, update: {}, create: { tenantId: a.tenantId, productId: l.productId, warehouseId: c.warehouseId } });
      await tx.$queryRaw`SELECT id FROM "StockLevel" WHERE "tenantId" = ${a.tenantId} AND "productId" = ${l.productId} AND "warehouseId" = ${c.warehouseId} FOR UPDATE`;
      const lvl = await tx.stockLevel.findFirstOrThrow({ where: { tenantId: a.tenantId, productId: l.productId, warehouseId: c.warehouseId } });
      const diff = l.counted! - lvl.onHand;
      if (!diff) continue;
      await tx.stockLevel.update({ where: { id: lvl.id }, data: { onHand: l.counted!, version: { increment: 1 } } });
      await tx.stockMovement.create({ data: { tenantId: a.tenantId, productId: l.productId, warehouseId: c.warehouseId, type: "ADJUST", quantity: diff, note: `count ${c.id}` } });
      changed++; net += diff; abs += Math.abs(diff); affectedSkus.push(sku.get(l.productId) ?? l.productId);
    }
    await tx.stockCount.updateMany({ where: { id: c.id, tenantId: a.tenantId }, data: { changedLines: changed, netUnits: net } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "stockcount.apply", entity: "StockCount", entityId: c.id, payload: { warehouseId: c.warehouseId, counted: lines.length, changed, netUnits: net, absUnits: abs } });
    return { changed, netUnits: net, affectedSkus };
  }, { timeout: 60_000 });
}

export async function cancelCount(a: Who & { countId: string }) {
  assertCan(a.actor, "stock:write");
  await prismaBase.$transaction(async (tx) => {
    const c = await openCount(tx as never, a, a.countId);
    await tx.stockCount.updateMany({ where: { id: c.id, tenantId: a.tenantId, status: "OPEN" }, data: { status: "CANCELLED" } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "stockcount.cancel", entity: "StockCount", entityId: c.id, payload: {} });
  });
}

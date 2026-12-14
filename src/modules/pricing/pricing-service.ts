import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";

type Who = { tenantId: string; actorId: string; actor: ActorLike };

export async function savePriceGroup(a: Who & { name: string; discountBp: number }) {
  assertCan(a.actor, "stock:write");
  const name = a.name.trim();
  if (name.length < 2 || name.length > 60) throw new AppError("pg_name");
  if (!Number.isInteger(a.discountBp) || a.discountBp < 0 || a.discountBp > 9000) throw new AppError("pg_discount");
  return prismaBase.$transaction(async (tx) => {
    const ex = await tx.priceGroup.findFirst({ where: { tenantId: a.tenantId, name } });
    if (ex) {
      await tx.priceGroup.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { discountBp: a.discountBp } });
    } else if ((await tx.priceGroup.findMany({ where: { tenantId: a.tenantId }, select: { id: true }, take: 51 })).length > 50) {
      throw new AppError("pg_limit");
    }
    const g = ex ?? (await tx.priceGroup.create({ data: { tenantId: a.tenantId, name, discountBp: a.discountBp } }));
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "pricegroup.save", entity: "PriceGroup", entityId: g.id, payload: { name, discountBp: a.discountBp } });
    return g.id;
  });
}

export async function deletePriceGroup(a: Who & { id: string }) {
  assertCan(a.actor, "stock:write");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.priceGroup.deleteMany({ where: { id: a.id, tenantId: a.tenantId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "pricegroup.delete", entity: "PriceGroup", entityId: a.id, payload: {} });
  });
}

/** Sabit/kademeli fiyat: (grup, SKU, minQty) için upsert. */
export async function setTier(a: Who & { groupId: string; sku: string; minQty: number; priceCents: number }) {
  assertCan(a.actor, "stock:write");
  if (!Number.isInteger(a.minQty) || a.minQty < 1 || a.minQty > 100000) throw new AppError("pg_qty");
  if (!Number.isInteger(a.priceCents) || a.priceCents < 0 || a.priceCents > 100_000_000) throw new AppError("pg_price");
  await prismaBase.$transaction(async (tx) => {
    const g = await tx.priceGroup.findFirst({ where: { id: a.groupId, tenantId: a.tenantId } });
    const p = await tx.product.findFirst({ where: { tenantId: a.tenantId, sku: a.sku.trim() } });
    if (!g || !p) throw new AppError("not_found");
    const ex = await tx.priceTier.findFirst({ where: { groupId: g.id, productId: p.id, minQty: a.minQty, tenantId: a.tenantId } });
    if (ex) await tx.priceTier.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { priceCents: a.priceCents } });
    else await tx.priceTier.create({ data: { tenantId: a.tenantId, groupId: g.id, productId: p.id, minQty: a.minQty, priceCents: a.priceCents } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "pricetier.set", entity: "PriceTier", entityId: `${g.id}:${p.id}:${a.minQty}`, payload: { group: g.name, sku: p.sku, minQty: a.minQty, priceCents: a.priceCents } });
  });
}

export async function removeTier(a: Who & { id: string }) {
  assertCan(a.actor, "stock:write");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.priceTier.deleteMany({ where: { id: a.id, tenantId: a.tenantId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "pricetier.remove", entity: "PriceTier", entityId: a.id, payload: {} });
  });
}

export async function assignCustomerGroup(a: Who & { customerId: string; groupId: string | null }) {
  assertCan(a.actor, "orders:write");
  await prismaBase.$transaction(async (tx) => {
    if (a.groupId && !(await tx.priceGroup.findFirst({ where: { id: a.groupId, tenantId: a.tenantId } }))) throw new AppError("not_found");
    const r = await tx.customer.updateMany({ where: { id: a.customerId, tenantId: a.tenantId }, data: { priceGroupId: a.groupId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "customer.pricegroup", entity: "Customer", entityId: a.customerId, payload: { groupId: a.groupId } });
  });
}

export async function setProductCost(a: Who & { sku: string; costCents: number | null }) {
  assertCan(a.actor, "stock:write");
  if (a.costCents !== null && (!Number.isInteger(a.costCents) || a.costCents < 0 || a.costCents > 100_000_000)) throw new AppError("pg_price");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.product.updateMany({ where: { tenantId: a.tenantId, sku: a.sku.trim() }, data: { costCents: a.costCents } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "product.cost", entity: "Product", entityId: a.sku.trim(), payload: { costCents: a.costCents } });
  });
}

/** Müşteri için SKU+adet birim fiyatı (grup yoksa liste fiyatı). */
export async function priceFor(a: { tenantId: string; customerId: string | null; sku: string; qty: number }) {
  const { resolveUnitPrice } = await import("./price");
  const p = await prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.sku.trim() } });
  if (!p) throw new AppError("not_found");
  const c = a.customerId ? await prismaBase.customer.findFirst({ where: { id: a.customerId, tenantId: a.tenantId } }) : null;
  const g = c?.priceGroupId ? await prismaBase.priceGroup.findFirst({ where: { id: c.priceGroupId, tenantId: a.tenantId } }) : null;
  const tiers = g ? await prismaBase.priceTier.findMany({ where: { tenantId: a.tenantId, groupId: g.id, productId: p.id } }) : [];
  return resolveUnitPrice({ baseCents: p.priceCents, discountBp: g?.discountBp, tiers, qty: a.qty });
}

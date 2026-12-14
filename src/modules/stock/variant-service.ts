import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";

/** Mevcut bir ürünü başka bir ürünün varyantı yap. Kurallar: tek seviye; kendisi olamaz; ana ürün varyant olamaz; varyantın kendi varyantı olamaz; set ile karıştırılmaz. */
export async function setVariant(a: { tenantId: string; actorId: string; variantSku: string; parentSku: string; label: string }) {
  const label = a.label.trim().slice(0, 100);
  if (!label) throw new AppError("variant_label");
  if (a.variantSku === a.parentSku) throw new AppError("variant_self");
  const [v, p] = await Promise.all([
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.variantSku }, include: { variants: { select: { id: true } }, bundleParts: { select: { id: true } } } }),
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.parentSku }, select: { id: true, parentId: true, sku: true } }),
  ]);
  if (!v || !p) throw new AppError("not_found");
  if (p.parentId || v.variants.length || v.bundleParts.length) throw new AppError("variant_nested");
  await prismaBase.$transaction(async (tx) => {
    await tx.product.updateMany({ where: { id: v.id, tenantId: a.tenantId }, data: { parentId: p.id, variantLabel: label } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "product.variant", entity: "Product", entityId: v.id, payload: { parent: p.sku, label } });
  });
}

export async function clearVariant(a: { tenantId: string; actorId: string; id: string }) {
  const v = await prismaBase.product.findFirst({ where: { id: a.id, tenantId: a.tenantId } });
  if (!v || !v.parentId) throw new AppError("not_found");
  await prismaBase.$transaction(async (tx) => {
    await tx.product.updateMany({ where: { id: v.id, tenantId: a.tenantId }, data: { parentId: null, variantLabel: null } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "product.variant.clear", entity: "Product", entityId: v.id, payload: { parentId: v.parentId } });
  });
}

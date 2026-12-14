import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";

/** Komponente zu einem Set hinzufügen/aktualisieren. Regeln: einstufig; Set ≠ Komponente; Komponente darf selbst kein Set sein; ein Set darf nicht Komponente sein. */
export async function setBundleComponent(a: { tenantId: string; actorId: string; bundleSku: string; componentSku: string; quantity: number }) {
  if (!Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > 1000) throw new AppError("bundle_qty");
  if (a.bundleSku === a.componentSku) throw new AppError("bundle_self");
  const [bundle, comp] = await Promise.all([
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.bundleSku }, include: { partOf: { select: { id: true } } } }),
    prismaBase.product.findFirst({ where: { tenantId: a.tenantId, sku: a.componentSku }, include: { bundleParts: { select: { id: true } } } }),
  ]);
  if (!bundle || !comp) throw new AppError("not_found");
  if (comp.bundleParts.length || bundle.partOf.length) throw new AppError("bundle_nested");
  await prismaBase.$transaction(async (tx) => {
    await tx.bundleComponent.upsert({
      where: { bundleId_componentId: { bundleId: bundle.id, componentId: comp.id } },
      update: { quantity: a.quantity },
      create: { tenantId: a.tenantId, bundleId: bundle.id, componentId: comp.id, quantity: a.quantity },
    });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "bundle.component", entity: "Product", entityId: bundle.id, payload: { component: comp.sku, quantity: a.quantity } });
  });
}

export async function removeBundleComponent(a: { tenantId: string; actorId: string; id: string }) {
  const c = await prismaBase.bundleComponent.findFirst({ where: { id: a.id, tenantId: a.tenantId } });
  if (!c) throw new AppError("not_found");
  await prismaBase.$transaction(async (tx) => {
    await tx.bundleComponent.deleteMany({ where: { id: c.id, tenantId: a.tenantId } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "bundle.component.remove", entity: "Product", entityId: c.bundleId, payload: { componentId: c.componentId } });
  });
}

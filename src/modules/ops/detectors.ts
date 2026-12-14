import { prismaBase } from "../core/tenant-db";
import { reportAttention, reportSuccess, type IncidentKind } from "./incident-service";

const DAY = 86400000;
/** Teslim süresine tanınan tolerans (gün) — bundan sonra "gecikti" sayılır. */
export const DELAY_GRACE_DAYS = 3;

/** Saf: sipariş gecikti mi? (orderedAt + teslim süresi + tolerans < now). Kaç gün geç? 0 = gecikme yok. */
export function poDaysLate(p: { orderedAt: Date | null; createdAt: Date; leadTimeDays: number }, now: Date): number {
  const expected = (p.orderedAt ?? p.createdAt).getTime() + (p.leadTimeDays + DELAY_GRACE_DAYS) * DAY;
  return now.getTime() > expected ? Math.max(1, Math.floor((now.getTime() - expected) / DAY)) : 0;
}
/** Saf: stok satırı tutarsız mı? (negatif eldeki veya negatif rezerve) */
export const stockBroken = (s: { onHand: number; reserved: number }) => s.onHand < 0 || s.reserved < 0;

/** Tespit: geciken tedarikçi siparişleri + tutarsız stok → insan dikkati gerektiren olay. */
export async function detectAttention(a: { now?: Date; tenantId?: string } = {}) {
  const now = a.now ?? new Date();
  const scope = a.tenantId ? { tenantId: a.tenantId } : {};
  const pos = await prismaBase.purchaseOrder.findMany({ where: { ...scope, status: { in: ["ORDERED", "PARTIAL"] } }, include: { supplier: { select: { name: true, leadTimeDays: true } } }, take: 500 });
  let late = 0;
  for (const po of pos) {
    const d = poDaysLate({ orderedAt: po.orderedAt, createdAt: po.createdAt, leadTimeDays: po.supplier.leadTimeDays }, now);
    if (d > 0) { late++; await reportAttention({ tenantId: po.tenantId, kind: "SUPPLIER_DELAY", entityId: po.id, message: `${po.number} · ${po.supplier.name} · +${d} d`, now }); }
  }
  const lv = await prismaBase.stockLevel.findMany({ where: { ...scope, OR: [{ onHand: { lt: 0 } }, { reserved: { lt: 0 } }] }, include: { product: { select: { sku: true } } }, take: 500 });
  for (const s of lv) await reportAttention({ tenantId: s.tenantId, kind: "STOCK_INCONSISTENT", entityId: s.id, message: `${s.product.sku} · onHand ${s.onHand} · reserved ${s.reserved}`, now });
  return { late, broken: lv.length };
}

/** Doğrulama: durum gerçekten düzeldi mi? (sipariş teslim alındı/iptal; stok satırı tutarlı) */
export async function attentionCleared(inc: { tenantId: string; kind: string; entityId: string }, now = new Date()): Promise<boolean> {
  if (inc.kind === "SUPPLIER_DELAY") {
    const po = await prismaBase.purchaseOrder.findFirst({ where: { id: inc.entityId, tenantId: inc.tenantId }, include: { supplier: { select: { leadTimeDays: true } } } });
    if (!po || !["ORDERED", "PARTIAL"].includes(po.status)) return true;
    return poDaysLate({ orderedAt: po.orderedAt, createdAt: po.createdAt, leadTimeDays: po.supplier.leadTimeDays }, now) === 0;
  }
  if (inc.kind === "STOCK_INCONSISTENT") {
    const s = await prismaBase.stockLevel.findFirst({ where: { id: inc.entityId, tenantId: inc.tenantId } });
    return !s || !stockBroken(s);
  }
  return false;
}

/** Açık dikkat olaylarını gözden geçirir; düzelenleri kapatır. */
export async function verifyAttention(a: { now?: Date; tenantId?: string } = {}) {
  const now = a.now ?? new Date();
  const open = await prismaBase.incident.findMany({ where: { kind: { in: ["SUPPLIER_DELAY", "STOCK_INCONSISTENT"] }, status: { in: ["OPEN", "NEEDS_HUMAN"] }, ...(a.tenantId ? { tenantId: a.tenantId } : {}) }, take: 500 });
  let resolved = 0;
  for (const inc of open) {
    if (await attentionCleared(inc, now) && (await reportSuccess({ tenantId: inc.tenantId, kind: inc.kind as IncidentKind, entityId: inc.entityId, now, resolution: "condition_cleared" }))) resolved++;
  }
  return resolved;
}

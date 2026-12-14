import { prismaBase, tenantDb } from "../../core/tenant-db";
import type { Storage } from "../../core/storage";
import { parseAmazonSettlement } from "./parse";
import { reconcile } from "./reconcile";

/**
 * Amazon settlement içe aktarma: depola → ayrıştır → siparişlerle eşle → komisyonu siparişe yaz.
 * Idempotent: aynı settlement-id ikinci kez içe aktarılmaz.
 * TODO(sor): komisyon/ücret kalemlerinin muhasebe kaydı (gider hesabı eşlemesi Steuerberater ile) ve ödeme (deposit) mutabakatı.
 */
export async function importAmazonSettlement(a: { tenantId: string; tsv: string; storage: Storage }) {
  const parsed = parseAmazonSettlement(a.tsv);
  const existing = await prismaBase.settlement.findFirst({
    where: { tenantId: a.tenantId, channelType: "AMAZON", externalId: parsed.settlementId },
  });
  if (existing) return { duplicate: true as const, settlementId: existing.id };

  const ids = [...new Set(parsed.lines.map((l) => l.orderId).filter((x): x is string => !!x))];
  const db = tenantDb(a.tenantId);
  const orders = ids.length
    ? await db.order.findMany({
        where: { externalId: { in: ids }, channel: { type: "AMAZON" } },
        select: { id: true, externalId: true, totalCents: true, shipments: { select: { costCents: true } } },
      })
    : [];
  const local = orders.map((o) => ({
    id: o.id, externalId: o.externalId ?? "", totalCents: o.totalCents,
    shippingCostCents: o.shipments.length && o.shipments.every((s) => s.costCents != null)
      ? o.shipments.reduce((t, s) => t + (s.costCents ?? 0), 0) : undefined,
  }));
  const report = reconcile(parsed, local);
  const idByExt = new Map(local.map((o) => [o.externalId, o.id]));

  const rawKey = `${a.tenantId}/settlements/${parsed.settlementId}.tsv`;
  await a.storage.put(rawKey, Buffer.from(a.tsv, "utf8"), "text/tab-separated-values");

  const settlement = await prismaBase.$transaction(async (tx) => {
    const s = await tx.settlement.create({
      data: {
        tenantId: a.tenantId, channelType: "AMAZON", externalId: parsed.settlementId,
        periodStart: parsed.periodStart, periodEnd: parsed.periodEnd, payoutCents: BigInt(parsed.totalCents),
        currency: parsed.currency, rawStorageKey: rawKey,
      },
    });
    await tx.settlementLine.createMany({
      data: parsed.lines.map((l) => ({
        settlementId: s.id, orderExternalId: l.orderId, type: l.kind, amountCents: l.amountCents,
        matchedOrderId: l.orderId ? idByExt.get(l.orderId) ?? null : null,
      })),
    });
    for (const o of report.orders) {
      if (!o.localOrderId) continue;
      await tx.order.updateMany({ where: { id: o.localOrderId, tenantId: a.tenantId }, data: { channelFeesCents: Math.max(0, -o.feesCents) } });
    }
    return s;
  });

  return { duplicate: false as const, settlementId: settlement.id, report };
}

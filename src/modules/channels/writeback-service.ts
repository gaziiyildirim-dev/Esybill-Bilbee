import { prismaBase } from "../core/tenant-db";
import { decryptJson } from "../core/crypto";
import { bundleAvailable } from "../stock/stock-service";
import { persistChannelCreds } from "./sync-service";
import { ebayWriteBack, etsyWriteBack, kauflandWriteBack, ottoWriteBack, shopifyWriteBack, wooWriteBack, type EbayWbCreds, type ShopifyCreds, type WooCreds, type WriteBack } from "./writeback";

type Ch = { id?: string; type: string; externalShopId: string | null; encryptedCredentials: Uint8Array | null };

/** Kanal → Write-Back. Zugangsdaten unvollständig / Kanal ohne Unterstützung (Amazon, Manuell) → null. */
export function writeBackFor(ch: Ch, f?: typeof fetch): WriteBack | null {
  if (!ch.encryptedCredentials) return null;
  const c = decryptJson<Record<string, string>>(Buffer.from(ch.encryptedCredentials));
  if (ch.type === "SHOPIFY" && ch.externalShopId && c.accessToken && c.locationId) return shopifyWriteBack(ch.externalShopId, c as unknown as ShopifyCreds, f);
  if (ch.type === "WOOCOMMERCE" && ch.externalShopId && c.consumerKey && c.consumerSecret) return wooWriteBack(ch.externalShopId, c as unknown as WooCreds, f);
  if (ch.type === "EBAY" && c.refreshToken) return ebayWriteBack(c as unknown as EbayWbCreds, f);
  if (ch.type === "KAUFLAND" && c.clientKey && c.secretKey) return kauflandWriteBack(c as never, f);
  if (ch.type === "OTTO" && c.username && c.password) return ottoWriteBack(c as never, f);
  if (ch.type === "ETSY" && c.refreshToken && c.apiKey && c.shopId) { const id = ch.id; return etsyWriteBack(c as never, f, id ? (n) => persistChannelCreds(id, n) : undefined); }
  return null;
}

/** Verfügbarer Bestand = Σ(onHand − reserved) über alle Lager, nie negativ. Absolute Werte → Wiederholung ist idempotent. */
export async function pushStockForSkus(tenantId: string, skus: string[]) {
  const channels = await prismaBase.channel.findMany({ where: { tenantId, active: true } });
  const wbs = channels.map((c) => ({ c, wb: writeBackFor(c) })).filter((x): x is { c: typeof x.c; wb: WriteBack } => !!x.wb);
  if (!wbs.length || !skus.length) return { pushed: 0, errors: [] as string[] };
  const direct = await prismaBase.product.findMany({ where: { tenantId, sku: { in: skus } }, select: { id: true } });
  // Komponenten-Änderung → betroffene Sets mitziehen
  const parents = await prismaBase.bundleComponent.findMany({ where: { tenantId, componentId: { in: direct.map((d) => d.id) } }, select: { bundleId: true } });
  const ids = [...new Set([...direct.map((d) => d.id), ...parents.map((x) => x.bundleId)])];
  const products = await prismaBase.product.findMany({ where: { tenantId, id: { in: ids } }, include: { stock: true, bundleParts: { include: { component: { include: { stock: true } } } } } });
  const avail = (stock: { onHand: number; reserved: number }[]) => stock.reduce((s, l) => s + l.onHand - l.reserved, 0);
  let pushed = 0;
  const errors: string[] = [];
  for (const p of products) {
    const qty = p.bundleParts.length
      ? bundleAvailable(p.bundleParts.map((bp) => ({ available: avail(bp.component.stock), quantity: bp.quantity })))
      : Math.max(0, avail(p.stock));
    for (const { c, wb } of wbs) {
      try { await wb.pushStock(p.sku, qty); pushed++; } catch (e) { errors.push(`${c.type}:${p.sku}:${String(e).slice(0, 80)}`); }
    }
  }
  return { pushed, errors };
}

/** Versand an den Ursprungskanal der Bestellung melden. Kein Kanal / keine Unterstützung → still überspringen. */
export async function markShippedOnChannel(tenantId: string, orderId: string, f?: typeof fetch) {
  const order = await prismaBase.order.findFirst({
    where: { id: orderId, tenantId },
    include: { channel: true, shipments: { orderBy: { createdAt: "desc" }, take: 1, include: { carrierAccount: true } } },
  });
  const sh = order?.shipments[0];
  if (!order?.channel || !order.externalId || !sh?.trackingNumber) return { notified: false };
  const wb = writeBackFor(order.channel, f);
  if (!wb) return { notified: false };
  await wb.markShipped(order.externalId, sh.trackingNumber, sh.carrierAccount.carrier);
  return { notified: true };
}

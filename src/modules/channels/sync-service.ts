import { prismaBase } from "../core/tenant-db";
import { decryptJson } from "../core/crypto";
import { ingestOrder } from "../orders/ingest";
import type { UnifiedOrder } from "./types";
import { EbayAdapter, type EbayCredentials } from "./ebay/adapter";
import { ShopwareAdapter, type ShopwareCredentials } from "./shopware/adapter";
import { KauflandAdapter, type KauflandCredentials } from "./kaufland/adapter";
import { OttoAdapter, type OttoCredentials } from "./otto/adapter";
import { EtsyAdapter, type EtsyCredentials } from "./etsy/adapter";
import { encryptJson } from "../core/crypto";
import { AmazonAdapter, type AmazonCredentials } from "./amazon/adapter";

/** Poll-Kanäle (Amazon/eBay): neue Bestellungen holen → idempotent einlesen. lastSyncAt wird erst NACH erfolgreichem Lauf gesetzt (mit 5 min Überlappung). */
export async function syncChannel(channelId: string, now = new Date()) {
  const ch = await prismaBase.channel.findFirst({ where: { id: channelId, active: true } });
  if (!ch?.encryptedCredentials) return { created: 0, seen: 0, affectedSkus: [] as string[], orderIds: [] as string[], tenantId: undefined as string | undefined };
  const creds = decryptJson<unknown>(ch.encryptedCredentials);
  const since = new Date((ch.lastSyncAt ?? new Date(now.getTime() - 7 * 86400000)).getTime() - 5 * 60000);
  let orders: UnifiedOrder[];
  if (ch.type === "EBAY") orders = await new EbayAdapter(creds as EbayCredentials).fetchOrdersSince(since);
  else if (ch.type === "AMAZON") orders = await new AmazonAdapter(creds as AmazonCredentials).fetchOrdersSince(since);
  else if (ch.type === "SHOPWARE") orders = await new ShopwareAdapter(creds as ShopwareCredentials).fetchOrdersSince(since);
  else if (ch.type === "KAUFLAND") orders = await new KauflandAdapter(creds as KauflandCredentials).fetchOrdersSince(since);
  else if (ch.type === "OTTO") orders = await new OttoAdapter(creds as OttoCredentials).fetchOrdersSince(since);
  else if (ch.type === "ETSY") orders = await new EtsyAdapter(creds as EtsyCredentials, fetch, (c) => persistChannelCreds(ch.id, c)).fetchOrdersSince(since);
  else return { created: 0, seen: 0, affectedSkus: [] as string[], orderIds: [] as string[], tenantId: ch.tenantId };

  let created = 0;
  const affected = new Set<string>(), orderIds: string[] = [];
  for (const o of orders) {
    const r = await ingestOrder({ tenantId: ch.tenantId, channelId: ch.id, order: o });
    if (r.created) { created++; orderIds.push(r.orderId); r.affectedSkus.forEach((s) => affected.add(s)); }
  }
  await prismaBase.channel.updateMany({ where: { id: ch.id }, data: { lastSyncAt: now } });
  return { created, seen: orders.length, affectedSkus: [...affected], orderIds, tenantId: ch.tenantId };
}

/** Etsy rotiert das Refresh-Token: neuer Wert wird sofort verschlüsselt gespeichert. */
export async function persistChannelCreds(channelId: string, creds: unknown) {
  await prismaBase.channel.updateMany({ where: { id: channelId }, data: { encryptedCredentials: new Uint8Array(encryptJson(creds)) } });
}

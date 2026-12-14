import { prismaBase } from "../core/tenant-db";
import { AppError } from "../core/errors";
import type { RecoveryDeps } from "./incident-service";

/** Webhook olayının kanalını bul: Woo → externalId önekindeki host; Shopify → tenant'ta tek aktif kanal varsa o. */
export async function resolveWebhookChannel(tenantId: string, source: string, externalId: string) {
  const type = source === "woocommerce" ? "WOOCOMMERCE" : "SHOPIFY";
  const chans = await prismaBase.channel.findMany({ where: { tenantId, type, active: true }, select: { id: true, externalShopId: true } });
  if (source === "woocommerce") {
    const host = externalId.split(":")[0];
    const c = chans.find((x) => x.externalShopId === host);
    if (c) return c.id;
  }
  if (chans.length === 1) return chans[0]!.id;
  throw new AppError("incident_channel_ambiguous");
}

export function makeRecoveryDeps(a: {
  syncChannel: (channelId: string) => Promise<unknown>;
  enqueueWebhook: (j: { tenantId: string; channelId: string; webhookEventId: string }) => Promise<unknown>;
}): RecoveryDeps {
  return {
    syncChannel: a.syncChannel,
    async requeueWebhook(tenantId, eventId) {
      const ev = await prismaBase.webhookEvent.findFirst({ where: { id: eventId, tenantId } });
      if (!ev) throw new AppError("not_found");
      if (ev.processedAt) return; // zaten işlenmiş
      const channelId = await resolveWebhookChannel(tenantId, ev.source, ev.externalId);
      await a.enqueueWebhook({ tenantId, channelId, webhookEventId: ev.id });
    },
  };
}

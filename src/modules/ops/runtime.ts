import { syncChannel } from "../channels/sync-service";
import { pushStockQueue, runRulesQueue, shopifyOrderQueue } from "@/workers/queues";
import { makeRecoveryDeps } from "./deps";

/** Web tarafı (kullanıcı "tekrar dene"): worker ile aynı yan etkiler (stok gönderimi, kurallar). */
export async function syncWithEffects(channelId: string) {
  const r = await syncChannel(channelId);
  if (r.tenantId) {
    if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: r.tenantId, skus: r.affectedSkus });
    for (const orderId of r.orderIds) await runRulesQueue.add("rules", { tenantId: r.tenantId, orderId, trigger: "order.created" });
  }
  return r;
}
export const webRecoveryDeps = () => makeRecoveryDeps({ syncChannel: syncWithEffects, enqueueWebhook: (j) => shopifyOrderQueue.add("order", j) });

import { Queue } from "bullmq";

export const connection = { url: process.env.REDIS_URL ?? "redis://localhost:6379" };

export const QUEUES = {
  shopifyOrder: "shopify-order",
  createLabel: "create-label",
  pushStock: "push-stock",
  runRules: "run-rules",
  channelSync: "channel-sync",
  dunning: "dunning-daily",
  recurring: "recurring-daily",
  agentSweep: "agent-sweep",
  incidentSweep: "incident-sweep",
  webhooks: "webhook-deliver",
  fx: "fx-sync",
} as const;

export interface ShopifyOrderJob { tenantId: string; channelId: string; webhookEventId: string }
export interface CreateLabelJob { tenantId: string; orderId: string; carrierAccountId: string }
export interface RunRulesJob { tenantId: string; orderId: string; trigger: "order.created" | "order.paid" | "order.shipped" }
export interface PushStockJob { tenantId: string; skus: string[] }

/** Kuyruklar ilk kullanımda bağlanır (derleme/import sırasında Redis'e dokunma). */
function lazyQueue<T>(name: string): Queue<T> {
  let q: Queue<T> | undefined;
  return new Proxy({} as Queue<T>, {
    get(_t, prop) {
      q ??= new Queue<T>(name, { connection, defaultJobOptions });
      const v = (q as unknown as Record<string | symbol, unknown>)[prop];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(q) : v;
    },
  });
}

const defaultJobOptions = { attempts: 5, backoff: { type: "exponential" as const, delay: 5000 }, removeOnComplete: 1000 };

export const shopifyOrderQueue = lazyQueue<ShopifyOrderJob>(QUEUES.shopifyOrder);
export const createLabelQueue = lazyQueue<CreateLabelJob>(QUEUES.createLabel);
export const pushStockQueue = lazyQueue<PushStockJob>(QUEUES.pushStock);
export const runRulesQueue = lazyQueue<RunRulesJob>(QUEUES.runRules);

export const channelSyncQueue = lazyQueue<Record<string, never>>(QUEUES.channelSync);

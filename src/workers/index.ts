import { Queue, Worker } from "bullmq";
import { prismaBase } from "@/modules/core/tenant-db";
import { S3Storage } from "@/modules/core/storage";
import { shopifyOrderToUnified } from "@/modules/channels/shopify/mapper";
import { wooOrderToUnified } from "@/modules/channels/woocommerce/mapper";
import { ingestOrder } from "@/modules/orders/ingest";
import { createLabel } from "@/modules/shipping/shipment-service";
import { runRulesForOrder } from "@/modules/ai-rules/rule-service";
import { makeRuleHandlers } from "./rule-handlers";
import { pruneRates, syncEcb } from "@/modules/fx/fx-service";
import { deliverDue, pruneDeliveries } from "@/modules/webhooks/service";
import { runDueRecurring } from "@/modules/recurring/recurring-service";
import { sendInvoiceEmail } from "@/modules/email/email-service";
import { runDunning } from "@/modules/payments/dunning-service";
import { emailSender } from "@/lib/deps";
import { markShippedOnChannel, pushStockForSkus } from "@/modules/channels/writeback-service";
import { sweepPolicies } from "@/modules/agent/policy";
import { syncChannel } from "@/modules/channels/sync-service";
import { detectAttention, verifyAttention } from "@/modules/ops/detectors";
import { recoverIncidents, reportFailure, reportSuccess } from "@/modules/ops/incident-service";
import { syncWithEffects, webRecoveryDeps } from "@/modules/ops/runtime";
import { channelSyncQueue, connection, pushStockQueue, runRulesQueue, shopifyOrderQueue, QUEUES, type CreateLabelJob, type PushStockJob, type RunRulesJob, type ShopifyOrderJob } from "./queues";

const labelStorage = new S3Storage(process.env.S3_BUCKET_LABELS ?? "");
const wormStorage = new S3Storage(process.env.S3_BUCKET_INVOICES ?? "");

new Worker<ShopifyOrderJob>(
  QUEUES.shopifyOrder,
  async (job) => {
    const ev = await prismaBase.webhookEvent.findUnique({ where: { id: job.data.webhookEventId } });
    if (!ev || ev.processedAt) return;
    try {
      const order = ev.source === "woocommerce" ? wooOrderToUnified(ev.payload) : shopifyOrderToUnified(ev.payload);
      const r = await ingestOrder({ tenantId: job.data.tenantId, channelId: job.data.channelId, order });
      if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: job.data.tenantId, skus: r.affectedSkus });
      if (r.created) {
        await runRulesQueue.add("rules", { tenantId: job.data.tenantId, orderId: r.orderId, trigger: "order.created" });
        if (order.paid) await runRulesQueue.add("rules", { tenantId: job.data.tenantId, orderId: r.orderId, trigger: "order.paid" });
      }
      await prismaBase.webhookEvent.update({ where: { id: ev.id }, data: { processedAt: new Date(), error: null } });
    } catch (e) {
      await prismaBase.webhookEvent.update({ where: { id: ev.id }, data: { error: String(e) } });
      throw e; // BullMQ yeniden dener
    }
  },
  { connection, concurrency: 5 },
);

new Worker<CreateLabelJob>(
  QUEUES.createLabel,
  async (job) => {
    const r = await createLabel({ ...job.data, storage: labelStorage });
    if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: job.data.tenantId, skus: r.affectedSkus });
    try { await markShippedOnChannel(job.data.tenantId, job.data.orderId); } catch (e) { console.error("markShipped failed", job.data.orderId, String(e)); }
  },
  { connection, concurrency: 3 },
);

new Worker<PushStockJob>(
  QUEUES.pushStock,
  async (job) => {
    const r = await pushStockForSkus(job.data.tenantId, job.data.skus);
    if (r.errors.length) throw new Error(`stock push partial failure: ${r.errors.join("; ")}`); // BullMQ yeniden dener (mutlak değerler → idempotent)
  },
  { connection, concurrency: 5 },
);

new Worker<RunRulesJob>(
  QUEUES.runRules,
  async (job) => {
    await runRulesForOrder({ ...job.data, handlers: makeRuleHandlers(job.data.tenantId, wormStorage) });
  },
  { connection, concurrency: 5 },
);

console.log("workers hazır");

/** Amazon/eBay: her 10 dakikada aktif kanalları tara (tek tekrarlı iş; kanal başına hata diğerlerini engellemez). */
new Worker(
  QUEUES.channelSync,
  async () => {
    const channels = await prismaBase.channel.findMany({ where: { active: true, type: { in: ["AMAZON", "EBAY", "SHOPWARE", "KAUFLAND", "OTTO", "ETSY"] } }, select: { id: true, tenantId: true } });
    for (const ch of channels) {
      try {
        await syncWithEffects(ch.id);
        await reportSuccess({ tenantId: ch.tenantId, kind: "CHANNEL_SYNC", entityId: ch.id }).catch(() => undefined);
      } catch (e) {
        console.error("channel sync failed", ch.id, String(e));
        await reportFailure({ tenantId: ch.tenantId, kind: "CHANNEL_SYNC", entityId: ch.id, error: e }).catch((x) => console.error("incident report failed", String(x)));
      }
    }
  },
  { connection, concurrency: 1 },
);
void channelSyncQueue.upsertJobScheduler("channel-sync-10m", { every: 10 * 60 * 1000 }, { name: "sync" });

/** Günlük 08:00 (Berlin): dunningAuto açık her firma için sıradaki kademe hatırlatmalar. Firma başına hata diğerlerini engellemez. */
new Worker(
  QUEUES.dunning,
  async () => {
    const tenants = await prismaBase.tenant.findMany({ where: { dunningAuto: true }, select: { id: true } });
    for (const t of tenants) {
      try {
        const r = await runDunning({ tenantId: t.id, actorId: "system:dunning", sender: emailSender });
        console.log("dunning", t.id, JSON.stringify({ sent: r.sent.length, noEmail: r.skippedNoEmail.length, failed: r.failed.length }));
      } catch (e) { console.error("dunning failed", t.id, String(e)); }
    }
  },
  { connection, concurrency: 1 },
);
/** Günlük 06:00 (Berlin): vadesi gelen tekrarlayan fatura şablonları. */
new Worker(
  QUEUES.recurring,
  async () => {
    const r = await runDueRecurring({
      issue: { wormStorage },
      afterIssue: async (invoiceId) => {
        const inv = await prismaBase.invoice.findFirst({ where: { id: invoiceId }, select: { tenantId: true } });
        if (inv) await sendInvoiceEmail({ tenantId: inv.tenantId, actorId: "system:recurring", invoiceId, deps: { sender: emailSender, wormStorage } });
      },
    });
    console.log("recurring", JSON.stringify(r));
  },
  { connection },
);
/** Giden webhook teslimatı: her dakika; gece temizlik. */
new Worker(
  QUEUES.webhooks,
  async (job) => {
    if (job.name === "prune") { await pruneDeliveries(); return; }
    const r = await deliverDue();
    if (r.sent || r.failed) console.log("webhooks", JSON.stringify(r));
  },
  { connection, concurrency: 1 },
);
void new Queue(QUEUES.webhooks, { connection }).upsertJobScheduler("webhooks-1m", { every: 60_000 }, { name: "deliver" });
void new Queue(QUEUES.webhooks, { connection }).upsertJobScheduler("webhooks-prune", { pattern: "30 3 * * *", tz: "Europe/Berlin" }, { name: "prune" });
/** EZB günlük kurları: iş günleri 16:30 Berlin (EZB ~16:00'da yayımlar) + açılışta bir kez; haftalık temizlik. */
new Worker(
  QUEUES.fx,
  async (job) => {
    if (job.name === "prune") { await pruneRates(); return; }
    const r = await syncEcb();
    console.log("fx sync", JSON.stringify(r));
  },
  { connection, concurrency: 1 },
);
void new Queue(QUEUES.fx, { connection }).upsertJobScheduler("fx-ecb", { pattern: "30 16 * * 1-5", tz: "Europe/Berlin" }, { name: "sync" });
void new Queue(QUEUES.fx, { connection }).add("sync", {}, { removeOnComplete: true }).catch(() => undefined); // açılışta bir kez
void new Queue(QUEUES.fx, { connection }).upsertJobScheduler("fx-prune", { pattern: "0 4 * * 0", tz: "Europe/Berlin" }, { name: "prune" });
void new Queue(QUEUES.recurring, { connection }).upsertJobScheduler("recurring-0600", { pattern: "0 6 * * *", tz: "Europe/Berlin" }, { name: "run" });
void new Queue(QUEUES.dunning, { connection }).upsertJobScheduler("dunning-0800", { pattern: "0 8 * * *", tz: "Europe/Berlin" }, { name: "run" });

/** Autopilot: her 10 dakikada tüm politikaları süpür (GÖLGE → öneri, AUTO → çalıştır). */
new Worker(
  QUEUES.agentSweep,
  async () => {
    try {
      const r = await sweepPolicies({ deps: { wormStorage, emailSender } });
      if (r.proposed || r.executed || r.failed || r.paused) console.log("autopilot", JSON.stringify(r));
    } catch (e) { console.error("autopilot sweep failed", String(e)); }
  },
  { connection, concurrency: 1 },
);
void new Queue(QUEUES.agentSweep, { connection }).upsertJobScheduler("agent-sweep-10m", { every: 10 * 60 * 1000 }, { name: "sweep" });

/** Sorun çözme: her 5 dakikada tespit + güvenli otomatik düzeltme + doğrulama (webhook/kanal). */
new Worker(
  QUEUES.incidentSweep,
  async () => {
    const att = await detectAttention();
    const cleared = await verifyAttention();
    if (att.late || att.broken || cleared) console.log("attention sweep", JSON.stringify({ ...att, cleared }));
    const r = await recoverIncidents({ deps: webRecoveryDeps() });
    if (r.detected || r.resolved || r.retried || r.escalated) console.log("incident sweep", JSON.stringify(r));
  },
  { connection, concurrency: 1 },
);
void new Queue(QUEUES.incidentSweep, { connection }).upsertJobScheduler("incident-sweep-5m", { every: 5 * 60 * 1000 }, { name: "sweep" });

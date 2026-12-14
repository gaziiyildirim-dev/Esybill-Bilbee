import { createHmac, randomBytes } from "node:crypto";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { decryptJson, encryptJson } from "../core/crypto";
import { assertCan, type ActorLike } from "../core/rbac";
import { assertResolvesPublic, checkWebhookUrl, postJson, type Poster } from "./net";

export const EVENTS = ["order.created", "invoice.issued"] as const;
export type EventType = (typeof EVENTS)[number] | "webhook.test";
export const MAX_ENDPOINTS = 10;
export const MAX_ATTEMPTS = 7;
export const BACKOFF_MIN = [1, 5, 30, 120, 360, 720]; // deneme n başarısız → sonraki n. bekleme (dk)
export const DISABLE_AFTER = 15; // ardışık başarısız teslimat → uç nokta otomatik kapanır
const LEASE_MS = 5 * 60_000;

/** İmza: HMAC-SHA256(secret, `${timestamp}.${body}`), hex. Alıcı zaman damgasını (±5 dk) ve imzayı sabit zamanlı doğrulamalı. */
export const sign = (secret: string, ts: number, body: string) => createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

export async function createEndpoint(a: { tenantId: string; actorId: string; actor: ActorLike; url: string; events: string[] }) {
  assertCan(a.actor, "channels:manage");
  let u: URL;
  try { u = checkWebhookUrl(a.url.trim()); } catch (e) { throw new AppError(e instanceof Error && e.message === "url_private" ? "webhook_url_private" : "webhook_url"); }
  const events = [...new Set(a.events)];
  if (!events.length || events.some((e) => !(EVENTS as readonly string[]).includes(e))) throw new AppError("webhook_events");
  try { await assertResolvesPublic(u.hostname.replace(/^\[|\]$/g, "")); } catch (e) { throw new AppError(e instanceof Error && e.message === "url_private" ? "webhook_url_private" : "webhook_url_dns"); }
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  return prismaBase.$transaction(async (tx) => {
    if ((await tx.webhookEndpoint.findMany({ where: { tenantId: a.tenantId }, select: { id: true }, take: MAX_ENDPOINTS + 1 })).length >= MAX_ENDPOINTS) throw new AppError("webhook_limit");
    const ep = await tx.webhookEndpoint.create({ data: { tenantId: a.tenantId, url: u.toString(), secretEnc: encryptJson(secret) as never, events } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "webhook.create", entity: "WebhookEndpoint", entityId: ep.id, payload: { host: u.hostname, events: events.sort() } });
    return { id: ep.id, secret };
  });
}

export async function deleteEndpoint(a: { tenantId: string; actorId: string; actor: ActorLike; id: string }) {
  assertCan(a.actor, "channels:manage");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.webhookEndpoint.deleteMany({ where: { id: a.id, tenantId: a.tenantId } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "webhook.delete", entity: "WebhookEndpoint", entityId: a.id, payload: {} });
  });
}

export async function setEndpointActive(a: { tenantId: string; actorId: string; actor: ActorLike; id: string; active: boolean }) {
  assertCan(a.actor, "channels:manage");
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.webhookEndpoint.updateMany({ where: { id: a.id, tenantId: a.tenantId }, data: { active: a.active, ...(a.active ? { failures: 0 } : {}) } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: a.active ? "webhook.enable" : "webhook.disable", entity: "WebhookEndpoint", entityId: a.id, payload: {} });
  });
}

/** Olayı eşleşen etkin uç noktalara kuyruklar. ASLA fırlatmaz (iş akışını bozmamalı); (uç nokta, dedupeKey) tekil → aynı olay çift gitmez.
 *  Yük bilinçli olarak MİNİMAL (kimlik + özet; kişisel veri yok) — ayrıntı için API'den çekilir. */
export async function emitEvent(a: { tenantId: string; type: EventType; entityId: string; data: Record<string, unknown>; onlyEndpointId?: string; now?: Date }) {
  try {
    const now = a.now ?? new Date();
    const eps = await prismaBase.webhookEndpoint.findMany({ where: { tenantId: a.tenantId, active: true, ...(a.onlyEndpointId ? { id: a.onlyEndpointId } : {}) }, take: MAX_ENDPOINTS });
    for (const ep of eps) {
      if (a.type !== "webhook.test" && !ep.events.includes(a.type)) continue;
      const dedupeKey = a.type === "webhook.test" ? `test:${now.getTime()}` : `${a.type}:${a.entityId}`;
      if (await prismaBase.webhookDelivery.findFirst({ where: { endpointId: ep.id, dedupeKey } })) continue;
      try { await prismaBase.webhookDelivery.create({ data: { tenantId: a.tenantId, endpointId: ep.id, event: a.type, dedupeKey, payload: { type: a.type, createdAt: now.toISOString(), data: a.data } as never, nextAttemptAt: now } }); } catch { /* yarış: tekil kısıt → zaten kuyrukta */ }
    }
  } catch (e) { console.error("webhook emit failed", e instanceof Error ? e.message : String(e)); }
}

/** Vadesi gelen teslimatları gönderir. Kiralama (lease) ile atomik sahiplenme; 2xx = başarı. Başarısız: artan bekleme, MAX_ATTEMPTS sonra DEAD.
 *  Ardışık DISABLE_AFTER başarısızlıkta uç nokta kapanır (ölü uç noktayı sonsuza dek yormayız). */
export async function deliverDue(a: { now?: Date; post?: Poster } = {}) {
  const now = a.now ?? new Date(), post = a.post ?? postJson;
  const due = await prismaBase.webhookDelivery.findMany({ where: { status: "PENDING", nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: "asc" }, take: 50 });
  const out = { sent: 0, failed: 0, dead: 0 };
  for (const d of due) {
    const claim = await prismaBase.webhookDelivery.updateMany({ where: { id: d.id, status: "PENDING", nextAttemptAt: d.nextAttemptAt }, data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } } });
    if (!claim.count) continue;
    const attempt = d.attempts + 1;
    const ep = await prismaBase.webhookEndpoint.findFirst({ where: { id: d.endpointId, tenantId: d.tenantId } });
    if (!ep || !ep.active) { await prismaBase.webhookDelivery.updateMany({ where: { id: d.id }, data: { status: "DEAD", lastError: "endpoint_inactive" } }); out.dead++; continue; }
    let status = 0, error: string | null = null;
    try {
      const secret = decryptJson<string>(Buffer.from(ep.secretEnc));
      const body = JSON.stringify({ id: d.id, ...(d.payload as object) });
      const ts = Math.floor(now.getTime() / 1000);
      status = (await post(ep.url, { "x-webhook-id": d.id, "x-webhook-event": d.event, "x-webhook-timestamp": String(ts), "x-webhook-signature": `sha256=${sign(secret, ts, body)}` }, body)).status;
      if (status < 200 || status >= 300) error = `http_${status}`;
    } catch (e) { error = (e instanceof Error ? e.message : String(e)).slice(0, 120); }
    if (!error) {
      await prismaBase.webhookDelivery.updateMany({ where: { id: d.id }, data: { status: "SUCCESS", lastStatus: status, lastError: null, deliveredAt: now } });
      await prismaBase.webhookEndpoint.updateMany({ where: { id: ep.id, tenantId: ep.tenantId }, data: { failures: 0 } });
      out.sent++; continue;
    }
    const dead = attempt >= MAX_ATTEMPTS;
    await prismaBase.webhookDelivery.updateMany({ where: { id: d.id }, data: dead ? { status: "DEAD", lastStatus: status || null, lastError: error } : { nextAttemptAt: new Date(now.getTime() + BACKOFF_MIN[Math.min(attempt, BACKOFF_MIN.length) - 1]! * 60_000), lastStatus: status || null, lastError: error } });
    const failures = ep.failures + 1;
    await prismaBase.webhookEndpoint.updateMany({ where: { id: ep.id, tenantId: ep.tenantId }, data: { failures, ...(failures >= DISABLE_AFTER ? { active: false } : {}) } });
    if (failures >= DISABLE_AFTER) await prismaBase.$transaction(async (tx) => appendAudit(tx, { tenantId: ep.tenantId, actorId: "system:webhooks", action: "webhook.autodisable", entity: "WebhookEndpoint", entityId: ep.id, payload: { failures } }));
    out.failed++; if (dead) out.dead++;
  }
  return out;
}

/** Bakım: eski teslimat kayıtlarını temizler (başarılı 30 gün, ölü 90 gün). */
export async function pruneDeliveries(now = new Date()) {
  const d = (n: number) => new Date(now.getTime() - n * 86400000);
  await prismaBase.webhookDelivery.deleteMany({ where: { status: "SUCCESS", createdAt: { lt: d(30) } } });
  await prismaBase.webhookDelivery.deleteMany({ where: { status: "DEAD", createdAt: { lt: d(90) } } });
}

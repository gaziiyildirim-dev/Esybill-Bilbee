import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { backoffMs, classifyError, MAX_ATTEMPTS, sanitizeMessage } from "./classify";

export type IncidentKind = "CHANNEL_SYNC" | "WEBHOOK" | "SUPPLIER_DELAY" | "STOCK_INCONSISTENT";
/** Otomatik düzeltilemeyen, yalnızca insan müdahalesi isteyen türler: durum gerçekten düzelince (doğrulama) kendiliğinden kapanır. */
export const ATTENTION_KINDS: IncidentKind[] = ["SUPPLIER_DELAY", "STOCK_INCONSISTENT"];

export interface RecoveryDeps {
  /** Kanalı yeniden senkronize eder (yan etkileriyle); başarısızsa fırlatır. Başarı = doğrulama. */
  syncChannel(channelId: string): Promise<unknown>;
  /** Webhook olayını yeniden kuyruğa alır (idempotent: işlenmiş olay atlanır). */
  requeueWebhook(tenantId: string, eventId: string): Promise<void>;
}

const fp = (kind: string, entityId: string) => `${kind}:${entityId}`;

/** Hata bildir: yoksa açar, varsa günceller (kapalı/çözülmüş ise yeniden açar). Güvenli değilse doğrudan NEEDS_HUMAN. */
export async function reportFailure(a: { tenantId: string; kind: IncidentKind; entityId: string; error: unknown; now?: Date }) {
  const now = a.now ?? new Date();
  const message = sanitizeMessage(a.error instanceof Error ? a.error.message : String(a.error));
  const category = classifyError(message);
  const safe = MAX_ATTEMPTS[category] > 0;
  const f = fp(a.kind, a.entityId);
  const ex = await prismaBase.incident.findFirst({ where: { tenantId: a.tenantId, fingerprint: f } });
  if (ex?.status === "IGNORED") return ex; // kullanıcı kapattı: sessiz kal
  if (ex?.status === "OPEN" || ex?.status === "NEEDS_HUMAN") {
    // Aynı açık sorun tekrar etti; sayaç artar, deneme planı bozulmaz. Kategori kötüleştiyse (ör. AUTH) güncelle.
    const escalate = ex.status === "OPEN" && !safe;
    await prismaBase.incident.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { occurrences: { increment: 1 }, lastSeenAt: now, message, ...(escalate ? { category, status: "NEEDS_HUMAN", nextRetryAt: null } : {}) } });
    return ex;
  }
  const data = { category, status: safe ? ("OPEN" as const) : ("NEEDS_HUMAN" as const), message, attempts: 0, nextRetryAt: safe ? new Date(now.getTime() + backoffMs(category, 0)) : null, lastSeenAt: now, resolvedAt: null, resolution: null };
  if (ex) {
    await prismaBase.incident.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { ...data, occurrences: { increment: 1 } } });
    return ex;
  }
  return prismaBase.incident.create({ data: { tenantId: a.tenantId, kind: a.kind, entityId: a.entityId, fingerprint: f, firstSeenAt: now, ...data } });
}

/** İnsan dikkati gereken durum bildir (otomatik deneme yok → doğrudan NEEDS_HUMAN). Kapatılmış (IGNORED) ise sessiz kalır; çözülmüşse yeniden açar. */
export async function reportAttention(a: { tenantId: string; kind: IncidentKind; entityId: string; message: string; now?: Date }) {
  const now = a.now ?? new Date();
  const message = sanitizeMessage(a.message);
  const f = fp(a.kind, a.entityId);
  const ex = await prismaBase.incident.findFirst({ where: { tenantId: a.tenantId, fingerprint: f } });
  if (ex?.status === "IGNORED") return ex;
  if (ex?.status === "NEEDS_HUMAN" || ex?.status === "OPEN") {
    await prismaBase.incident.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { lastSeenAt: now, message } });
    return ex;
  }
  const data = { category: "DATA", status: "NEEDS_HUMAN" as const, message, attempts: 0, nextRetryAt: null, lastSeenAt: now, resolvedAt: null, resolution: null };
  if (ex) { await prismaBase.incident.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { ...data, occurrences: { increment: 1 } } }); return ex; }
  return prismaBase.incident.create({ data: { tenantId: a.tenantId, kind: a.kind, entityId: a.entityId, fingerprint: f, firstSeenAt: now, ...data } });
}

/** Başarı bildir (gerçek bir başarılı çalışma = doğrulama): açık sorun varsa çözülür. */
export async function reportSuccess(a: { tenantId: string; kind: IncidentKind; entityId: string; now?: Date; resolution?: string }) {
  const now = a.now ?? new Date();
  const inc = await prismaBase.incident.findFirst({ where: { tenantId: a.tenantId, fingerprint: fp(a.kind, a.entityId), status: { in: ["OPEN", "NEEDS_HUMAN"] } } });
  if (!inc) return false;
  const resolution = a.resolution ?? (inc.status === "NEEDS_HUMAN" ? "recovered" : "retry_ok");
  const r = await prismaBase.incident.updateMany({ where: { id: inc.id, tenantId: a.tenantId, status: { in: ["OPEN", "NEEDS_HUMAN"] } }, data: { status: "RESOLVED", resolvedAt: now, resolution, nextRetryAt: null, timesResolved: { increment: 1 } } });
  if (r.count) {
    await prismaBase.$transaction(async (tx) => {
      await appendAudit(tx, { tenantId: a.tenantId, actorId: "system:ops", action: "incident.resolve", entity: "Incident", entityId: inc.id, payload: { kind: inc.kind, category: inc.category, resolution, attempts: inc.attempts } });
    });
  }
  return r.count > 0;
}

/** Başarısız (işlenmemiş) webhook olaylarını tespit et → olay kaydı aç. */
export async function detectWebhookFailures(a: { now?: Date; tenantId?: string } = {}) {
  const now = a.now ?? new Date();
  const cutoff = new Date(now.getTime() - 10 * 60_000);
  const evs = await prismaBase.webhookEvent.findMany({ where: { processedAt: null, error: { not: null }, createdAt: { lt: cutoff }, tenantId: a.tenantId ?? { not: null }, source: { in: ["shopify", "woocommerce"] } }, take: 200 });
  for (const ev of evs) if (ev.tenantId) await reportFailure({ tenantId: ev.tenantId, kind: "WEBHOOK", entityId: ev.id, error: ev.error ?? "webhook failed", now });
  return evs.length;
}

/** Süpürme: tespit → (webhook için önce doğrula) → vadesi gelen güvenli düzeltmeleri dene → sonucu kaydet. */
export async function recoverIncidents(a: { deps: RecoveryDeps; now?: Date; tenantId?: string }) {
  const now = a.now ?? new Date();
  const out = { detected: 0, resolved: 0, retried: 0, escalated: 0 };
  out.detected = await detectWebhookFailures({ now, tenantId: a.tenantId });

  // 1) Daha önce yeniden kuyruğa alınan webhook'lar: işlendi mi? (gerçek doğrulama)
  const pending = await prismaBase.incident.findMany({ where: { kind: "WEBHOOK", status: { in: ["OPEN", "NEEDS_HUMAN"] }, attempts: { gt: 0 }, ...(a.tenantId ? { tenantId: a.tenantId } : {}) }, take: 200 });
  for (const inc of pending) {
    const ev = await prismaBase.webhookEvent.findUnique({ where: { id: inc.entityId } });
    if (ev?.processedAt && (await reportSuccess({ tenantId: inc.tenantId, kind: "WEBHOOK", entityId: inc.entityId, now, resolution: "retry_ok" }))) out.resolved++;
  }

  // 2) Vadesi gelen açık sorunlar
  const due = await prismaBase.incident.findMany({ where: { status: "OPEN", nextRetryAt: { lte: now }, ...(a.tenantId ? { tenantId: a.tenantId } : {}) }, orderBy: { nextRetryAt: "asc" }, take: 100 });
  for (const inc of due) {
    const cat = inc.category as keyof typeof MAX_ATTEMPTS;
    const prev = inc.attempts;
    const claimed = await prismaBase.incident.updateMany({ where: { id: inc.id, tenantId: inc.tenantId, status: "OPEN", attempts: prev }, data: { attempts: { increment: 1 }, nextRetryAt: null } });
    if (!claimed.count) continue; // başka süpürme aldı
    const attempts = prev + 1;
    try {
      if (inc.kind === "CHANNEL_SYNC") {
        await a.deps.syncChannel(inc.entityId);
        if (await reportSuccess({ tenantId: inc.tenantId, kind: "CHANNEL_SYNC", entityId: inc.entityId, now, resolution: "retry_ok" })) out.resolved++;
      } else if (inc.kind === "WEBHOOK") {
        await a.deps.requeueWebhook(inc.tenantId, inc.entityId);
        out.retried++;
        // doğrulama bir sonraki süpürmede (olay işlendi mi); yine de sonraki deneme planlanır
        await schedule(inc.id, inc.tenantId, cat, attempts, now, out);
      }
    } catch (e) {
      out.retried++;
      const message = sanitizeMessage(e instanceof Error ? e.message : String(e));
      const newCat = classifyError(message);
      await prismaBase.incident.updateMany({ where: { id: inc.id, tenantId: inc.tenantId }, data: { message, category: newCat, lastSeenAt: now } });
      await schedule(inc.id, inc.tenantId, newCat, attempts, now, out);
    }
  }
  return out;
}

async function schedule(id: string, tenantId: string, cat: keyof typeof MAX_ATTEMPTS, attempts: number, now: Date, out: { escalated: number }) {
  const row = await prismaBase.incident.findFirst({ where: { id, tenantId } });
  if (!row || row.status !== "OPEN") return; // arada çözüldü
  if (attempts >= MAX_ATTEMPTS[cat]) {
    await prismaBase.incident.updateMany({ where: { id, tenantId, status: "OPEN" }, data: { status: "NEEDS_HUMAN", nextRetryAt: null } });
    await prismaBase.$transaction(async (tx) => {
      await appendAudit(tx, { tenantId, actorId: "system:ops", action: "incident.escalate", entity: "Incident", entityId: id, payload: { category: cat, attempts } });
    });
    out.escalated++;
  } else {
    await prismaBase.incident.updateMany({ where: { id, tenantId, status: "OPEN" }, data: { nextRetryAt: new Date(now.getTime() + backoffMs(cat, attempts)) } });
  }
}

/** Kullanıcı: şimdi tekrar dene (NEEDS_HUMAN dahil; ör. kimlik bilgisini düzelttikten sonra). Sonuç doğrulanır. */
export async function retryNow(a: { tenantId: string; id: string; deps: RecoveryDeps; now?: Date }) {
  const now = a.now ?? new Date();
  const inc = await prismaBase.incident.findFirst({ where: { id: a.id, tenantId: a.tenantId } });
  if (!inc) throw new AppError("not_found");
  if (inc.status === "RESOLVED" || inc.status === "IGNORED") throw new AppError("incident_closed");
  if ((ATTENTION_KINDS as string[]).includes(inc.kind)) {
    const { attentionCleared } = await import("./detectors");
    if (!(await attentionCleared(inc))) throw new AppError("incident_not_cleared");
    await reportSuccess({ tenantId: a.tenantId, kind: inc.kind as IncidentKind, entityId: inc.entityId, now, resolution: "condition_cleared" });
    return { ok: true as const };
  }
  try {
    if (inc.kind === "CHANNEL_SYNC") {
      await a.deps.syncChannel(inc.entityId);
      await reportSuccess({ tenantId: a.tenantId, kind: "CHANNEL_SYNC", entityId: inc.entityId, now });
      return { ok: true as const };
    }
    await a.deps.requeueWebhook(a.tenantId, inc.entityId);
    await prismaBase.incident.updateMany({ where: { id: inc.id, tenantId: a.tenantId }, data: { status: "OPEN", attempts: Math.max(inc.attempts, 1), nextRetryAt: new Date(now.getTime() + 5 * 60_000) } });
    return { ok: true as const, pendingVerify: true };
  } catch (e) {
    const message = sanitizeMessage(e instanceof Error ? e.message : String(e));
    await prismaBase.incident.updateMany({ where: { id: inc.id, tenantId: a.tenantId }, data: { message, category: classifyError(message), lastSeenAt: now, occurrences: { increment: 1 } } });
    throw new AppError("incident_retry_failed");
  }
}

export async function ignoreIncident(a: { tenantId: string; userId: string; id: string }) {
  const r = await prismaBase.incident.updateMany({ where: { id: a.id, tenantId: a.tenantId, status: { in: ["OPEN", "NEEDS_HUMAN"] } }, data: { status: "IGNORED", resolution: "ignored", nextRetryAt: null } });
  if (!r.count) throw new AppError("incident_closed");
  await prismaBase.$transaction(async (tx) => {
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.userId, action: "incident.ignore", entity: "Incident", entityId: a.id, payload: {} });
  });
}

/** Deneyim hafızası: aynı tür+kategori için daha önce kaç sorun doğrulanmış şekilde çözüldü? */
export async function knownFix(tenantId: string, kind: string, category: string) {
  const rows = await prismaBase.incident.findMany({ where: { tenantId, kind, category, timesResolved: { gt: 0 } }, take: 50 });
  const n = rows.reduce((s, r) => s + r.timesResolved, 0);
  return n ? { times: n, resolution: rows.find((r) => r.resolution)?.resolution ?? "retry_ok" } : null;
}

import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { issueInvoiceForOrder, type IssueDeps } from "../invoicing/issue";
import { MAX_CATCHUP, nextRun, startOfDayUtc, type Interval } from "./schedule";

export interface RecurLine { name: string; quantity: number; unitPriceCents: number; taxRateBp: number }
const MAX_FAILURES = 3;

function cleanLines(raw: RecurLine[]): RecurLine[] {
  const lines = raw.map((l) => ({ name: String(l.name ?? "").trim().slice(0, 200), quantity: Math.trunc(Number(l.quantity)), unitPriceCents: Math.trunc(Number(l.unitPriceCents)), taxRateBp: Math.trunc(Number(l.taxRateBp)) }));
  if (!lines.length || lines.length > 50) throw new AppError("recur_lines");
  for (const l of lines) {
    if (!l.name || !(l.quantity >= 1 && l.quantity <= 100000) || !Number.isFinite(l.unitPriceCents) || l.unitPriceCents < 0 || l.unitPriceCents > 100_000_000 || ![0, 700, 1900].includes(l.taxRateBp)) throw new AppError("recur_lines");
  }
  return lines;
}

export async function createRecurring(a: { tenantId: string; actorId: string; customerId: string; name: string; interval: Interval; firstRun: Date; autoEmail?: boolean; lines: RecurLine[]; now?: Date }) {
  const now = a.now ?? new Date();
  const name = a.name.trim();
  if (name.length < 2 || name.length > 80) throw new AppError("recur_name");
  if (!["MONTHLY", "QUARTERLY", "YEARLY"].includes(a.interval)) throw new AppError("recur_name");
  const first = startOfDayUtc(a.firstRun);
  if (first.getTime() < startOfDayUtc(now).getTime()) throw new AppError("recur_past");
  const lines = cleanLines(a.lines);
  const cust = await prismaBase.customer.findFirst({ where: { id: a.customerId, tenantId: a.tenantId } });
  if (!cust) throw new AppError("not_found");
  const ba = cust.billingAddress as { line1?: string; postalCode?: string; city?: string; country?: string } | null;
  if (!ba?.line1 || !ba.postalCode || !ba.city || !ba.country) throw new AppError("recur_customer_address");
  return prismaBase.$transaction(async (tx) => {
    const r = await tx.recurringInvoice.create({ data: { tenantId: a.tenantId, customerId: cust.id, name, interval: a.interval, anchorDay: first.getUTCDate(), nextRunAt: first, autoEmail: a.autoEmail ?? true, lines: lines as unknown as import("@prisma/client").Prisma.InputJsonValue } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "recurring.create", entity: "RecurringInvoice", entityId: r.id, payload: { name, interval: a.interval, first: first.toISOString(), lines: lines.length } });
    return r;
  });
}

export async function setRecurringActive(a: { tenantId: string; actorId: string; id: string; active: boolean }) {
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.recurringInvoice.updateMany({ where: { id: a.id, tenantId: a.tenantId }, data: { active: a.active, ...(a.active ? { failures: 0, lastError: null } : {}) } });
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: a.active ? "recurring.resume" : "recurring.pause", entity: "RecurringInvoice", entityId: a.id, payload: {} });
  });
}

export async function deleteRecurring(a: { tenantId: string; actorId: string; id: string }) {
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.recurringInvoice.deleteMany({ where: { id: a.id, tenantId: a.tenantId } }); // geçmiş faturalar etkilenmez (sipariş/fatura bağımsız kayıtlar)
    if (!r.count) throw new AppError("not_found");
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "recurring.delete", entity: "RecurringInvoice", entityId: a.id, payload: {} });
  });
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

/** Tek şablon, tek dönem: sipariş (deterministik no → yeniden denemede çoğalmaz) + fatura. Başarılıysa nextRunAt ilerler. */
async function runOne(t: Awaited<ReturnType<typeof prismaBase.recurringInvoice.findMany>>[number], now: Date, issue: IssueDeps, after?: (invoiceId: string) => Promise<void>) {
  const period = t.nextRunAt;
  const number = `ABO-${t.id.slice(-8)}-${ymd(period)}`;
  const cust = await prismaBase.customer.findFirst({ where: { id: t.customerId, tenantId: t.tenantId } });
  if (!cust) throw new AppError("not_found");
  const ba = cust.billingAddress as { name?: string; line1: string; postalCode: string; city: string; country: string };
  const lines = t.lines as unknown as RecurLine[];
  let order = await prismaBase.order.findFirst({ where: { tenantId: t.tenantId, orderNumber: number }, include: { invoices: { select: { id: true } } } });
  if (!order) {
    const total = lines.reduce((s, l) => s + Math.round(l.quantity * l.unitPriceCents * (1 + l.taxRateBp / 10000)), 0);
    const created = await prismaBase.order.create({ data: {
      tenantId: t.tenantId, orderNumber: number, customerId: cust.id, status: "NEW", paymentStatus: "PENDING", totalCents: total, shippingAddress: { name: cust.name, ...ba }, placedAt: period, tags: ["abo"],
      items: { create: lines.map((l) => ({ sku: "ABO", name: l.name, quantity: l.quantity, unitPriceCents: l.unitPriceCents, taxRateBp: l.taxRateBp })) },
    } });
    order = { ...created, invoices: [] };
  }
  let invoiceId = order.invoices[0]?.id;
  if (!invoiceId) invoiceId = (await issueInvoiceForOrder({ tenantId: t.tenantId, actorId: "system:recurring", orderId: order.id, deps: issue })).invoiceId;
  const next = nextRun(period, t.interval as Interval, t.anchorDay);
  const ended = t.endsAt && next.getTime() > t.endsAt.getTime();
  await prismaBase.$transaction(async (tx) => {
    const r = await tx.recurringInvoice.updateMany({ where: { id: t.id, tenantId: t.tenantId, nextRunAt: period }, data: { nextRunAt: next, lastRunAt: now, runs: { increment: 1 }, failures: 0, lastError: null, ...(ended ? { active: false } : {}) } });
    if (r.count) await appendAudit(tx, { tenantId: t.tenantId, actorId: "system:recurring", action: "recurring.run", entity: "RecurringInvoice", entityId: t.id, payload: { period: period.toISOString(), invoiceId, orderNumber: number } });
  });
  if (t.autoEmail && cust.email && after) { try { await after(invoiceId); } catch { /* e-posta hatası faturayı geri almaz; fatura sayfasından tekrar gönderilebilir */ } }
  return invoiceId;
}

/** Vadesi gelen şablonları çalıştırır. Hata: şablonda saklanır, 3 ardışık hatada otomatik duraklatılır; diğer şablonları engellemez.
 *  Kaçırılan dönemler (worker kapalıyken) en fazla MAX_CATCHUP kadar art arda üretilir. */
export async function runDueRecurring(a: { now?: Date; tenantId?: string; issue: IssueDeps; afterIssue?: (invoiceId: string) => Promise<void> }) {
  const now = a.now ?? new Date();
  const due = await prismaBase.recurringInvoice.findMany({ where: { active: true, nextRunAt: { lte: now }, ...(a.tenantId ? { tenantId: a.tenantId } : {}) }, take: 200 });
  const out = { issued: 0, failed: 0, paused: 0 };
  for (const t0 of due) {
    let t = t0;
    try {
      for (let i = 0; i < MAX_CATCHUP && t.active && t.nextRunAt.getTime() <= now.getTime(); i++) {
        await runOne(t, now, a.issue, a.afterIssue); out.issued++;
        const fresh = await prismaBase.recurringInvoice.findFirst({ where: { id: t.id, tenantId: t.tenantId } });
        if (!fresh) break; t = fresh;
      }
      // MAX_CATCHUP'tan fazla kaçırıldıysa kalan dönemler atlanır (sessiz toplu fatura yerine bilinçli kayıp; denetimde görünür)
      if (t.active && t.nextRunAt.getTime() <= now.getTime()) {
        let skip = t.nextRunAt; while (skip.getTime() <= now.getTime()) skip = nextRun(skip, t.interval as Interval, t.anchorDay);
        await prismaBase.$transaction(async (tx) => {
          await tx.recurringInvoice.updateMany({ where: { id: t.id, tenantId: t.tenantId, nextRunAt: t.nextRunAt }, data: { nextRunAt: skip, lastError: "skipped_periods" } });
          await appendAudit(tx, { tenantId: t.tenantId, actorId: "system:recurring", action: "recurring.skip", entity: "RecurringInvoice", entityId: t.id, payload: { from: t.nextRunAt.toISOString(), to: skip.toISOString() } });
        });
      }
    } catch (e) {
      out.failed++;
      const failures = t0.failures + 1, pause = failures >= MAX_FAILURES;
      if (pause) out.paused++;
      await prismaBase.recurringInvoice.updateMany({ where: { id: t0.id, tenantId: t0.tenantId }, data: { failures, lastError: (e instanceof AppError ? e.code : String(e instanceof Error ? e.message : e)).slice(0, 200), ...(pause ? { active: false } : {}) } });
    }
  }
  return out;
}

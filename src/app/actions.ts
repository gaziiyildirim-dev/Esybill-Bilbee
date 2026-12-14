"use server";
import type { Role } from "@/modules/core/rbac";

import { redirect } from "next/navigation";
import { prismaBase } from "@/modules/core/tenant-db";
import { encryptJson } from "@/modules/core/crypto";
import { requirePerm } from "@/lib/auth";
import { emailSender, labelStorage, llm, wormStorage } from "@/lib/deps";
import { isShopDomain, isValidIban, isVatId } from "@/lib/validate";
import { issueAdvanceInvoice, issueInvoiceForOrder, stornoInvoice } from "@/modules/invoicing/issue";
import { decimalToCents } from "@/modules/invoicing/decimal";
import { createLabelQueue } from "@/workers/queues";
import { approveInboundDocument, receiveInboundDocument, rejectInboundDocument } from "@/modules/accounting/inbound/inbound-service";
import { createRuleFromText, setRuleStatus } from "@/modules/ai-rules/rule-service";
import { inviteMember } from "@/modules/core/tenant-service";
import { appendAudit } from "@/modules/core/audit-service";
import { getT } from "@/i18n/server";
import { isLang } from "@/i18n/config";
import { assignPayment, importBankFile } from "@/modules/payments/payment-service";
import { runDunning } from "@/modules/payments/dunning-service";
import { markShippedOnChannel } from "@/modules/channels/writeback-service";
import { pushStockQueue } from "@/workers/queues";
import { deleteNote } from "@/modules/agent/memory";
import { createPolicy, deletePolicy, pauseAllPolicies, pausePolicy, promotePolicy, resumePolicy } from "@/modules/agent/policy";
import { dismissSuggestion, suggestPolicies } from "@/modules/agent/learn";
import { proposeAction } from "@/modules/agent/agent";
import { addTag, removeTag } from "@/modules/orders/tags";
import { assertWarehouse } from "@/modules/core/scope";
import { createWarehouse, setDefaultWarehouse, transferStock } from "@/modules/stock/warehouse-service";
import { SERIES_KEYS, saveSeries, type SeriesKey } from "@/modules/core/numbering";
import { MAX_FOOTER, isHexColor, validateLogo } from "@/modules/documents/layout";
import { clearVariant, setVariant } from "@/modules/stock/variant-service";
import { importCustomers } from "@/modules/orders/customers-import-service";
import { removeBundleComponent, setBundleComponent } from "@/modules/stock/bundle-service";
import { markShippedManually } from "@/modules/shipping/shipment-service";
import { sendShippedEmail } from "@/modules/email/email-service";
import { registerReturn } from "@/modules/returns/return-service";
import { assertEmailVerified } from "@/modules/auth/auth-service";
import { sendInvoiceEmail } from "@/modules/email/email-service";
import { acceptQuote, createDocumentForOrder } from "@/modules/documents/document-service";
import type { DocType } from "@prisma/client";
import type { Key } from "@/i18n/dict/de";
import { errorText, type T } from "@/i18n/translate";
import { AppError } from "@/modules/core/errors";
import type { DhlCredentials } from "@/modules/shipping/dhl/adapter";

const go = (path: string, kind: "msg" | "err", text: string): never => redirect(`${path}?${kind}=${encodeURIComponent(text)}`);
const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const num = (fd: FormData, k: string) => {
  const v = str(fd, k);
  if (v === null) return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};
const ruleReason = (reason: string, t: T) => (`err.${reason}` in { "err.rule_short": 1, "err.rule_long": 1, "err.rule_unsupported": 1, "err.rule_ai": 1 } ? t(`err.${reason}` as never) : reason);
const tt = async (): Promise<T> => (await getT()).t;
const isRedirect = (e: unknown) => (e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT") ?? false;

// ───────── Bestellungen ─────────

/** Tek tık: seçili siparişler için fatura kes + etiket kuyruğa al. Hatalar sipariş bazında toplanır, diğerleri devam eder. */
export async function shipAndInvoice(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  await requirePerm("shipping:write");
  const t = await tt();
  const ids = fd.getAll("id").filter((x): x is string => typeof x === "string");
  if (!ids.length) go("/orders", "err", t("m.noSelection"));

  const carrier = await prismaBase.carrierAccount.findFirst({ where: { tenantId: ctx.tenantId, active: true } });
  let invoiced = 0, queued = 0;
  const errors: string[] = [];

  for (const id of ids) {
    const o = await prismaBase.order.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { invoices: { select: { kind: true, isAdvance: true, correctsInvoiceId: true } } } });
    if (!o) continue;
    const open = o.invoices.filter((i) => i.kind === "INVOICE" && !i.isAdvance).length - o.invoices.filter((i) => i.kind === "CREDIT_NOTE").length;
    if (open <= 0) {
      try {
        await issueInvoiceForOrder({ tenantId: ctx.tenantId, actorId: ctx.userId, orderId: id, deps: { wormStorage } });
        invoiced++;
      } catch (e) { errors.push(t("m.orderInvoiceErr", { order: o.orderNumber, msg: errorText(e, t) })); }
    }
    if (o.status !== "SHIPPED" && o.status !== "DELIVERED") {
      if (!carrier) errors.push(t("m.orderNoCarrier", { order: o.orderNumber }));
      else { await createLabelQueue.add("label", { tenantId: ctx.tenantId, orderId: id, carrierAccountId: carrier.id }); queued++; }
    }
  }
  const summary = t("m.shipSummary", { inv: invoiced, lbl: queued });
  if (errors.length) go("/orders", "err", t("m.withErrors", { summary, list: errors.join(" | ") }));
  go("/orders", "msg", summary);
}

export async function issueInvoiceAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const id = str(fd, "orderId") ?? "";
  const t = await tt();
  try {
    const r = await issueInvoiceForOrder({ tenantId: ctx.tenantId, actorId: ctx.userId, orderId: id, deps: { wormStorage } });
    go(`/orders/${id}`, "msg", t("m.invCreated", { no: r.number, format: r.format }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(`/orders/${id}`, "err", errorText(e, t));
  }
}

export async function issueAdvanceAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const id = str(fd, "orderId") ?? "";
  const t = await tt();
  try {
    const pct = num(fd, "percent");
    const amt = str(fd, "amount");
    const r = await issueAdvanceInvoice({ tenantId: ctx.tenantId, actorId: ctx.userId, orderId: id, ...(amt ? { grossCents: eurosToCents(amt) } : { percentBp: Math.round((pct ?? NaN) * 100) }), deps: { wormStorage } });
    go(`/orders/${id}`, "msg", t("m.advIssued", { no: r.number }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(`/orders/${id}`, "err", errorText(e, t));
  }
}

export async function createLabelAction(fd: FormData) {
  const ctx = await requirePerm("shipping:write");
  const id = str(fd, "orderId") ?? "";
  const t = await tt();
  const carrier = await prismaBase.carrierAccount.findFirst({ where: { tenantId: ctx.tenantId, active: true } });
  if (!carrier) go(`/orders/${id}`, "err", errorText(new AppError("carrier_missing"), t));
  await createLabelQueue.add("label", { tenantId: ctx.tenantId, orderId: id, carrierAccountId: carrier!.id });
  go(`/orders/${id}`, "msg", t("m.labelQueued"));
}

export async function stornoAction(fd: FormData) {
  const ctx = await requirePerm("invoices:storno");
  const invoiceId = str(fd, "invoiceId") ?? "";
  const reason = str(fd, "reason") ?? "";
  const t = await tt();
  try {
    const r = await stornoInvoice({ tenantId: ctx.tenantId, actorId: ctx.userId, invoiceId, reason, deps: { wormStorage } });
    go("/invoices", "msg", t("m.credited", { no: r.number }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/invoices", "err", errorText(e, t));
  }
}

const DOC_TYPES = ["QUOTE", "PROFORMA", "ORDER_CONFIRMATION", "DELIVERY_NOTE"] as const;
export async function createDocumentAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const orderId = str(fd, "orderId") ?? "";
  const type = str(fd, "type") as DocType;
  const t = await tt();
  if (!DOC_TYPES.includes(type as (typeof DOC_TYPES)[number])) go(`/orders/${orderId}`, "err", t("err.unknown"));
  try {
    const d = await createDocumentForOrder({ tenantId: ctx.tenantId, actorId: ctx.userId, orderId, type, storage: wormStorage });
    go(`/orders/${orderId}`, "msg", t("m.docCreated", { type: t(`doc.${type}` as Key), no: d.number }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(`/orders/${orderId}`, "err", errorText(e, t));
  }
}

export async function acceptQuoteAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const documentId = str(fd, "documentId") ?? "";
  const orderId = str(fd, "orderId") ?? "";
  const t = await tt();
  try {
    const d = await acceptQuote({ tenantId: ctx.tenantId, actorId: ctx.userId, documentId, storage: wormStorage });
    go(`/orders/${orderId}`, "msg", t("m.docCreated", { type: t("doc.ORDER_CONFIRMATION"), no: d.number }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(`/orders/${orderId}`, "err", errorText(e, t));
  }
}

export async function registerReturnAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const orderId = str(fd, "orderId") ?? "";
  const t = await tt();
  const picks: { orderItemId: string; quantity: number }[] = [];
  fd.forEach((v, k) => { if (k.startsWith("qty_")) picks.push({ orderItemId: k.slice(4), quantity: Number(v || 0) }); });
  try {
    const r = await registerReturn({
      tenantId: ctx.tenantId, actorId: ctx.userId, orderId, picks, reason: str(fd, "reason") ?? "",
      restock: fd.get("restock") === "on", refund: fd.get("refund") === "on", deps: { wormStorage },
    });
    if (r.creditError) go(`/orders/${orderId}`, "err", t("m.returnedCreditErr", { err: errorText(new AppError(r.creditError), t) }));
    go(`/orders/${orderId}`, "msg", r.creditNoteNumber ? t("m.returnedCredit", { no: r.creditNoteNumber }) : t("m.returned"));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(`/orders/${orderId}`, "err", errorText(e, t));
  }
}

export async function importBankAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) go("/receivables", "err", t("m.pickFile"));
  if ((file as File).size > 5 * 1024 * 1024) go("/receivables", "err", t("m.tooBig"));
  try {
    const f = file as File;
    const r = await importBankFile({ tenantId: ctx.tenantId, actorId: ctx.userId, fileName: f.name, text: await f.text() });
    go("/receivables", "msg", t("m.bankImported", { total: r.total, matched: r.matched, unmatched: r.unmatched, dup: r.duplicates }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/receivables", "err", errorText(e, t));
  }
}

export async function assignPaymentAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  try {
    await assignPayment({ tenantId: ctx.tenantId, actorId: ctx.userId, paymentId: str(fd, "paymentId") ?? "", invoiceId: fd.get("ignore") ? null : str(fd, "invoiceId") });
    go("/receivables", "msg", t("m.paymentAssigned"));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/receivables", "err", errorText(e, t));
  }
}

export async function runDunningAction() {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  try {
    const r = await runDunning({ tenantId: ctx.tenantId, actorId: ctx.userId, sender: emailSender });
    go("/receivables", "msg", t("m.dunningDone", { sent: r.sent.length, noMail: r.skippedNoEmail.length, failed: r.failed.length }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/receivables", "err", errorText(e, t));
  }
}

const CARRIERS = ["DHL", "DPD", "HERMES", "GLS", "DP", "OTHER"] as const;
export async function shipManualAction(fd: FormData) {
  const ctx = await requirePerm("shipping:write");
  const orderId = str(fd, "orderId") ?? "";
  const t = await tt();
  const carrier = str(fd, "carrier") as (typeof CARRIERS)[number];
  const back = `/orders/${orderId}`;
  if (!CARRIERS.includes(carrier)) go(back, "err", t("err.unknown"));
  const file = fd.get("label");
  try {
    const r = await markShippedManually({
      tenantId: ctx.tenantId, orderId, carrier, trackingNumber: str(fd, "tracking") ?? "", storage: labelStorage,
      labelPdf: file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : undefined,
    });
    if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: ctx.tenantId, skus: r.affectedSkus }).catch(() => undefined);
    await markShippedOnChannel(ctx.tenantId, orderId).catch(() => undefined); // Kanalmeldung darf den Versand nie blockieren
    if (fd.get("notify") === "on") {
      try {
        await sendShippedEmail({ tenantId: ctx.tenantId, orderId, sender: emailSender });
        go(back, "msg", t("m.shippedManualMail", { no: r.trackingNumber }));
      } catch (e) {
        if (isRedirect(e)) throw e;
        go(back, "err", t("m.shippedManualMailErr", { no: r.trackingNumber, err: errorText(e, t) }));
      }
    }
    go(back, "msg", t("m.shippedManual", { no: r.trackingNumber }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(back, "err", errorText(e, t));
  }
}

export async function importCustomersAction(fd: FormData) {
  const ctx = await requirePerm("orders:write");
  const t = await tt();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) go("/customers", "err", t("m.pickFile"));
  if ((file as File).size > 5 * 1024 * 1024) go("/customers", "err", t("m.tooBig"));
  try {
    const r = await importCustomers({ tenantId: ctx.tenantId, actorId: ctx.userId, text: await (file as File).text() });
    go("/customers", "msg", t("m.customersImported", { created: r.created, dup: r.duplicates, skipped: r.skipped }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/customers", "err", errorText(e, t));
  }
}

export async function markPackedAction(fd: FormData) {
  const ctx = await requirePerm("shipping:write");
  const t = await tt();
  const orderId = str(fd, "orderId") ?? "";
  const o = await prismaBase.order.findFirst({ where: { id: orderId, tenantId: ctx.tenantId } });
  if (!o) go("/pack", "err", t("err.not_found"));
  if (o!.status === "SHIPPED" || o!.status === "DELIVERED") go("/pack", "err", t("err.order_shipped"));
  await prismaBase.$transaction(async (tx) => {
    await tx.order.updateMany({ where: { id: o!.id, tenantId: ctx.tenantId }, data: { status: "PACKED" } });
    await appendAudit(tx, { tenantId: ctx.tenantId, actorId: ctx.userId, action: "order.packed", entity: "Order", entityId: o!.id, payload: {} });
  });
  go("/pack", "msg", t("m.packed", { no: o!.orderNumber }));
}

export async function saveBundleAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try {
    await setBundleComponent({ tenantId: ctx.tenantId, actorId: ctx.userId, bundleSku: str(fd, "bundleSku") ?? "", componentSku: str(fd, "componentSku") ?? "", quantity: num(fd, "quantity") ?? 0 });
  } catch (e) { go("/products", "err", errorText(e, t)); }
  go("/products", "msg", t("m.bundleSaved"));
}

export async function saveVariantAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try {
    await setVariant({ tenantId: ctx.tenantId, actorId: ctx.userId, variantSku: str(fd, "variantSku") ?? "", parentSku: str(fd, "parentSku") ?? "", label: str(fd, "label") ?? "" });
  } catch (e) { go("/products", "err", errorText(e, t)); }
  go("/products", "msg", t("m.variantSaved"));
}

export async function clearVariantAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try { await clearVariant({ tenantId: ctx.tenantId, actorId: ctx.userId, id: str(fd, "id") ?? "" }); } catch (e) { go("/products", "err", errorText(e, t)); }
  go("/products", "msg", t("m.variantSaved"));
}

export async function removeBundleAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try { await removeBundleComponent({ tenantId: ctx.tenantId, actorId: ctx.userId, id: str(fd, "id") ?? "" }); } catch (e) { go("/products", "err", errorText(e, t)); }
  go("/products", "msg", t("m.bundleSaved"));
}

export async function emailInvoiceAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const invoiceId = str(fd, "invoiceId") ?? "";
  const back = str(fd, "back") === "orders" ? `/orders/${str(fd, "orderId") ?? ""}` : "/invoices";
  const t = await tt();
  try {
    await assertEmailVerified(ctx.userId);
    const r = await sendInvoiceEmail({ tenantId: ctx.tenantId, actorId: ctx.userId, invoiceId, deps: { sender: emailSender, wormStorage }, to: str(fd, "to") ?? undefined });
    go(back, "msg", t("m.emailSent", { to: r.to }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go(back, "err", errorText(e, t));
  }
}

// ───────── Eingangsbelege ─────────

export async function uploadInbound(fd: FormData) {
  const ctx = await requirePerm("inbound:approve");
  const t = await tt();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) go("/inbound", "err", t("m.pickFile"));
  const f = file as File;
  if (f.size > 10 * 1024 * 1024) go("/inbound", "err", t("m.tooBig"));
  const lower = f.name.toLowerCase();
  const mime = f.type || (lower.endsWith(".xml") ? "application/xml" : lower.endsWith(".pdf") ? "application/pdf" : "application/octet-stream");

  let target = "/inbound";
  let text = "";
  let kind: "msg" | "err" = "msg";
  try {
    const tenant = await prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId }, select: { plan: true } });
    const r = await receiveInboundDocument({
      tenantId: ctx.tenantId, plan: tenant.plan, source: "upload", fileName: f.name, mime,
      bytes: new Uint8Array(await f.arrayBuffer()), llm, wormStorage,
    });
    target = `/inbound/${r.id}`;
    text = r.duplicate ? t("m.docDup") : t("m.docRead");
  } catch (e) { kind = "err"; text = errorText(e, t); }
  go(target, kind, text);
}

export async function approveInbound(fd: FormData) {
  const ctx = await requirePerm("inbound:approve");
  const docId = str(fd, "docId") ?? "";
  const t = await tt();
  try {
    await approveInboundDocument({ tenantId: ctx.tenantId, actorId: ctx.userId, docId, expenseAccount: str(fd, "account") ?? "" });
  } catch (e) { go(`/inbound/${docId}`, "err", errorText(e, t)); }
  go("/inbound", "msg", t("m.docBooked"));
}

export async function rejectInbound(fd: FormData) {
  const ctx = await requirePerm("inbound:approve");
  await rejectInboundDocument({ tenantId: ctx.tenantId, actorId: ctx.userId, docId: str(fd, "docId") ?? "" });
  go("/inbound", "msg", (await tt())("m.docRejected"));
}

// ───────── Regeln ─────────

export async function createRule(fd: FormData) {
  const ctx = await requirePerm("rules:write");
  const t = await tt();
  let to = "/rules?err=" + encodeURIComponent(t("err.unknown"));
  try {
    const r = await createRuleFromText({ tenantId: ctx.tenantId, actorRole: ctx, text: str(fd, "text") ?? "", llm });
    to = r.ok
      ? `/rules?draft=${r.ruleId}&a=${encodeURIComponent(r.assumptions.join("|"))}`
      : `/rules?err=${encodeURIComponent(ruleReason(r.reason, t))}`;
  } catch (e) { to = `/rules?err=${encodeURIComponent(errorText(e, t))}`; }
  redirect(to);
}

export async function setRule(fd: FormData) {
  const ctx = await requirePerm("rules:write");
  const status = str(fd, "status") === "ACTIVE" ? "ACTIVE" : "PAUSED";
  const t = await tt();
  try {
    await setRuleStatus({ tenantId: ctx.tenantId, actorId: ctx.userId, actorRole: ctx, ruleId: str(fd, "ruleId") ?? "", status });
  } catch (e) { go("/rules", "err", errorText(e, t)); }
  go("/rules", "msg", status === "ACTIVE" ? t("m.ruleOn") : t("m.rulePaused"));
}

// ───────── Produkte ─────────

export async function createProduct(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  const sku = str(fd, "sku"), name = str(fd, "name");
  if (!sku || !name) go("/products", "err", t("m.skuNameReq"));
  try {
    const price = decimalToCents((str(fd, "price") ?? "0").replace(",", "."));
    const qty = num(fd, "qty") ?? 0;
    if (Number.isNaN(qty) || qty < 0) throw new AppError("qty_invalid");
    await prismaBase.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          tenantId: ctx.tenantId, sku: sku!, name: name!, priceCents: price, ean: str(fd, "ean"), hsCode: str(fd, "hsCode"),
          originCountry: str(fd, "origin")?.toUpperCase() ?? null, weightGrams: num(fd, "weight") ?? null, minStock: Math.max(0, num(fd, "minStock") ?? 0),
        },
      });
      const wh = await tx.warehouse.findFirstOrThrow({ where: { tenantId: ctx.tenantId, isDefault: true } });
      if (qty > 0) assertWarehouse(ctx.whScope, wh.id);
      await tx.stockLevel.create({ data: { tenantId: ctx.tenantId, productId: p.id, warehouseId: wh.id, onHand: qty } });
      if (qty > 0) await tx.stockMovement.create({ data: { tenantId: ctx.tenantId, productId: p.id, warehouseId: wh.id, type: "RECEIVE", quantity: qty } });
    });
  } catch (e) { go("/products", "err", errorText(e, t)); }
  go("/products", "msg", t("m.productCreated", { sku: sku! }));
}

export async function orderTagAction(fd: FormData) {
  const ctx = await requirePerm("orders:write");
  const t = await tt();
  const id = str(fd, "orderId") ?? "";
  const back = `/orders/${encodeURIComponent(id)}`;
  try {
    const o = await prismaBase.order.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { tags: true } });
    if (!o) throw new AppError("not_found");
    const rm = str(fd, "remove");
    const tags = rm ? removeTag(o.tags, rm) : addTag(o.tags, str(fd, "tag") ?? "");
    await prismaBase.order.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { tags } });
  } catch (e) { go(back, "err", errorText(e, t)); }
  go(back, "msg", t("m.tagsSaved"));
}

async function apCtx() {
  const ctx = await requirePerm("orders:read");
  return { ctx, t: await tt(), actor: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms } };
}
const AP = "/agent/autopilot";
async function apRun(fn: (a: { tenantId: string; userId: string; role: Role }, id: string) => Promise<unknown>, fd: FormData, okKey: "m.apPromoted" | "m.apChanged") {
  const { t, actor } = await apCtx();
  try { await fn(actor, str(fd, "id") ?? ""); } catch (e) { go(AP, "err", errorText(e, t)); }
  go(AP, "msg", t(okKey));
}
export async function promotePolicyAction(fd: FormData) { return apRun((a, id) => promotePolicy({ ...a, id }), fd, "m.apPromoted"); }
export async function pausePolicyAction(fd: FormData) { return apRun((a, id) => pausePolicy({ ...a, id }), fd, "m.apChanged"); }
export async function resumePolicyAction(fd: FormData) { return apRun((a, id) => resumePolicy({ ...a, id }), fd, "m.apChanged"); }
export async function deletePolicyAction(fd: FormData) { return apRun((a, id) => deletePolicy({ ...a, id }), fd, "m.apChanged"); }
export async function pauseAllPoliciesAction() {
  const { t, actor } = await apCtx();
  let n = 0;
  try { n = await pauseAllPolicies(actor); } catch (e) { go(AP, "err", errorText(e, t)); }
  go(AP, "msg", t("m.apPausedAll", { n }));
}
export async function acceptSuggestionAction(fd: FormData) {
  const { ctx, t, actor } = await apCtx();
  try {
    const sig = str(fd, "signature") ?? "";
    const s = (await suggestPolicies({ tenantId: ctx.tenantId, userId: ctx.userId })).find((x) => x.signature === sig);
    if (!s) throw new AppError("not_found");
    await createPolicy({ ...actor, name: t(`agent.tool.${s.tool}` as Key).slice(0, 80), tool: s.tool, args: s.args, conditions: s.conditions });
  } catch (e) { go(AP, "err", errorText(e, t)); }
  go(AP, "msg", t("m.apChanged"));
}
export async function dismissSuggestionAction(fd: FormData) {
  const { ctx, t } = await apCtx();
  await dismissSuggestion({ tenantId: ctx.tenantId, userId: ctx.userId, signature: str(fd, "signature") ?? "" });
  go(AP, "msg", t("m.apChanged"));
}
export async function deleteNoteAction(fd: FormData) {
  const { ctx, t } = await apCtx();
  await deleteNote({ tenantId: ctx.tenantId, userId: ctx.userId, id: str(fd, "id") ?? "" });
  go(AP, "msg", t("m.noteDeleted"));
}
export async function proposeFromBriefingAction(fd: FormData) {
  const { ctx, t } = await apCtx();
  try {
    const tool = str(fd, "tool") ?? "";
    if (tool !== "run_dunning") throw new AppError("unknown"); // yalnızca özetin önerebildiği araçlar
    await proposeAction({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, whScope: ctx.whScope, deps: { wormStorage, emailSender } }, tool, {});
  } catch (e) { go("/agent", "err", errorText(e, t)); }
  go("/agent", "msg", t("agent.pending"));
}

export async function createWarehouseAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try { await createWarehouse({ tenantId: ctx.tenantId, actorId: ctx.userId, name: str(fd, "name") ?? "" }); } catch (e) { go("/warehouses", "err", errorText(e, t)); }
  go("/warehouses", "msg", t("m.warehouseSaved"));
}

export async function setDefaultWarehouseAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try { await setDefaultWarehouse({ tenantId: ctx.tenantId, actorId: ctx.userId, id: str(fd, "id") ?? "" }); } catch (e) { go("/warehouses", "err", errorText(e, t)); }
  go("/warehouses", "msg", t("m.warehouseSaved"));
}

export async function transferStockAction(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  try {
    await transferStock({ tenantId: ctx.tenantId, actorId: ctx.userId, sku: str(fd, "sku") ?? "", fromId: str(fd, "fromId") ?? "", toId: str(fd, "toId") ?? "", quantity: num(fd, "qty") ?? NaN, scope: ctx.whScope });
  } catch (e) { go("/warehouses", "err", errorText(e, t)); }
  go("/warehouses", "msg", t("m.transferred"));
}

export async function receiveStock(fd: FormData) {
  const ctx = await requirePerm("stock:write");
  const productId = str(fd, "productId") ?? "";
  const t = await tt();
  const qty = num(fd, "qty");
  if (qty === null || Number.isNaN(qty) || qty <= 0) go("/products", "err", t("err.qty_invalid"));
  await prismaBase.$transaction(async (tx) => {
    const chosen = str(fd, "warehouseId");
    const wh = await tx.warehouse.findFirstOrThrow({ where: { tenantId: ctx.tenantId, ...(chosen ? { id: chosen } : { isDefault: true }) } });
    assertWarehouse(ctx.whScope, wh.id);
    const lvl = await tx.stockLevel.findFirst({ where: { tenantId: ctx.tenantId, productId, warehouseId: wh.id } });
    if (lvl) await tx.stockLevel.update({ where: { id: lvl.id }, data: { onHand: { increment: qty! }, version: { increment: 1 } } });
    else await tx.stockLevel.create({ data: { tenantId: ctx.tenantId, productId, warehouseId: wh.id, onHand: qty! } });
    await tx.stockMovement.create({ data: { tenantId: ctx.tenantId, productId, warehouseId: wh.id, type: "RECEIVE", quantity: qty! } });
  });
  go("/products", "msg", t("m.received"));
}

// ───────── Einstellungen ─────────

export async function saveSeriesAction(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  const year = new Date().getUTCFullYear();
  try {
    for (const key of SERIES_KEYS) {
      const prefix = str(fd, `prefix_${key}`), next = num(fd, `next_${key}`);
      if (prefix === null && next === null) continue;
      await saveSeries({ tenantId: ctx.tenantId, actorId: ctx.userId, key: key as SeriesKey, prefix: prefix ?? "", nextNumber: next ?? NaN, year });
    }
  } catch (e) { go("/settings", "err", errorText(e, t)); }
  go("/settings", "msg", t("m.seriesSaved"));
}

export async function saveLayoutAction(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  const accent = str(fd, "pdfAccent");
  const footer = str(fd, "pdfFooter");
  if (accent && !isHexColor(accent)) go("/settings", "err", t("m.colorInvalid"));
  if (footer && footer.length > MAX_FOOTER) go("/settings", "err", t("m.numInvalid"));
  const data: { pdfAccent: string | null; pdfFooter: string | null; pdfLogo?: Uint8Array<ArrayBuffer> | null } = { pdfAccent: accent, pdfFooter: footer };
  try {
    const file = fd.get("logo");
    if (fd.get("removeLogo") === "on") data.pdfLogo = null;
    else if (file instanceof File && file.size > 0) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      validateLogo(bytes);
      data.pdfLogo = bytes;
    }
  } catch (e) { go("/settings", "err", errorText(e, t)); }
  await prismaBase.tenant.update({ where: { id: ctx.tenantId }, data });
  go("/settings", "msg", t("m.layoutSaved"));
}

export async function saveSettings(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  const iban = str(fd, "iban");
  const vat = str(fd, "vatId")?.replace(/\s/g, "").toUpperCase() ?? null;
  if (iban && !isValidIban(iban)) go("/settings", "err", t("m.ibanInvalid"));
  if (vat && !isVatId(vat)) go("/settings", "err", t("m.vatInvalid"));
  const terms = num(fd, "paymentTermsDays") ?? 14;
  const consultant = num(fd, "datevConsultantNo"), client = num(fd, "datevClientNo");
  if ([terms, consultant, client].some((n) => n !== null && Number.isNaN(n))) go("/settings", "err", t("m.numInvalid"));
  const line1 = str(fd, "line1"), postalCode = str(fd, "postalCode"), city = str(fd, "city");
  const dFirst = num(fd, "dunningFirstAfterDays") ?? 3, dStep = num(fd, "dunningStepDays") ?? 14;
  if ([dFirst, dStep].some((n) => Number.isNaN(n) || n < 0 || n > 365)) go("/settings", "err", t("m.numInvalid"));
  const fee = (k: string) => { try { return Math.max(0, decimalToCents((str(fd, k) ?? "0").replace(",", "."))); } catch { return NaN; } };
  const fees = [fee("fee1"), fee("fee2"), fee("fee3")];
  if (fees.some(Number.isNaN)) go("/settings", "err", t("m.numInvalid"));
  const baseRaw = str(fd, "baseRate");
  let baseRateBp: number | null = null;
  if (baseRaw) { try { baseRateBp = decimalToCents(baseRaw.replace(",", ".")); } catch { go("/settings", "err", t("m.numInvalid")); } }
  const lang = str(fd, "language");

  await prismaBase.tenant.update({
    where: { id: ctx.tenantId },
    data: {
      legalName: str(fd, "legalName"), vatId: vat, taxNumber: str(fd, "taxNumber"),
      address: line1 && postalCode && city ? { line1, postalCode, city } : undefined,
      iban: iban?.replace(/\s/g, "").toUpperCase() ?? null, bic: str(fd, "bic"),
      contactName: str(fd, "contactName"), contactPhone: str(fd, "contactPhone"), contactEmail: str(fd, "contactEmail"),
      paymentTermsDays: terms, datevConsultantNo: consultant, datevClientNo: client,
      smallBusiness: fd.get("smallBusiness") === "on", ossEnabled: fd.get("ossEnabled") === "on",
      dunningAuto: fd.get("dunningAuto") === "on", dunningFirstAfterDays: dFirst, dunningStepDays: dStep, dunningFeesCents: fees, baseRateBp,
      ...(isLang(lang) ? { language: lang } : {}),
    },
  });
  go("/settings", "msg", t("m.settingsSaved"));
}

export async function saveDhl(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const tr = await tt();
  const t = await prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId } });
  const a = t.address as { line1?: string; postalCode?: string; city?: string } | null;
  if (!a?.line1 || !a.postalCode || !a.city) go("/settings", "err", tr("m.needAddress"));
  const username = str(fd, "username"), password = str(fd, "password"), apiKey = str(fd, "apiKey"), billingNumber = str(fd, "billingNumber");
  if (!username || !password || !apiKey || !billingNumber) go("/settings", "err", tr("m.dhlAll"));
  const creds: DhlCredentials = {
    username: username!, password: password!, apiKey: apiKey!, billingNumber: billingNumber!, sandbox: fd.get("sandbox") === "on",
    shipper: { name: t.legalName ?? t.name, line1: a!.line1!, postalCode: a!.postalCode!, city: a!.city!, country: t.country },
  };
  const blob = encryptJson(creds);
  const existing = await prismaBase.carrierAccount.findFirst({ where: { tenantId: ctx.tenantId, carrier: "DHL" } });
  if (existing) await prismaBase.carrierAccount.update({ where: { id: existing.id }, data: { encryptedCredentials: new Uint8Array(blob), active: true } });
  else await prismaBase.carrierAccount.create({ data: { tenantId: ctx.tenantId, carrier: "DHL", name: "DHL Paket", encryptedCredentials: new Uint8Array(blob) } });
  go("/settings", "msg", tr("m.dhlSaved"));
}

async function saveCarrier(carrier: "GLS" | "DPD", name: string, creds: unknown) {
  const ctx = await requirePerm("channels:manage");
  const blob = encryptJson(creds);
  const existing = await prismaBase.carrierAccount.findFirst({ where: { tenantId: ctx.tenantId, carrier } });
  if (existing) await prismaBase.carrierAccount.update({ where: { id: existing.id }, data: { encryptedCredentials: new Uint8Array(blob), active: true } });
  else await prismaBase.carrierAccount.create({ data: { tenantId: ctx.tenantId, carrier, name, encryptedCredentials: new Uint8Array(blob) } });
}
async function shipperOf(tenantId: string, tr: Awaited<ReturnType<typeof tt>>) {
  const t = await prismaBase.tenant.findFirstOrThrow({ where: { id: tenantId } });
  const a = t.address as { line1?: string; postalCode?: string; city?: string } | null;
  if (!a?.line1 || !a.postalCode || !a.city) go("/settings", "err", tr("m.needAddress"));
  return { name: t.legalName ?? t.name, line1: a!.line1!, postalCode: a!.postalCode!, city: a!.city!, country: t.country };
}
export async function saveGls(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const tr = await tt();
  const username = str(fd, "username"), password = str(fd, "password"), endpoint = str(fd, "endpoint"), contactId = str(fd, "contactId");
  if (!username || !password || !endpoint || !contactId) go("/settings", "err", tr("m.carrierAll"));
  try { (await import("@/modules/shipping/gls/adapter")).assertGlsEndpoint(endpoint!); } catch (e) { if (isRedirect(e)) throw e; go("/settings", "err", errorText(e, tr)); }
  await shipperOf(ctx.tenantId, tr); // adres şartı
  await saveCarrier("GLS", "GLS", { username: username!, password: password!, endpoint: endpoint!, contactId: contactId! } satisfies import("@/modules/shipping/gls/adapter").GlsCredentials);
  go("/settings", "msg", tr("m.carrierSaved", { carrier: "GLS" }));
}
export async function saveDpd(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const tr = await tt();
  const delisId = str(fd, "delisId"), password = str(fd, "password"), depot = str(fd, "depot");
  if (!delisId || !password || !depot) go("/settings", "err", tr("m.carrierAll"));
  const shipper = await shipperOf(ctx.tenantId, tr);
  await saveCarrier("DPD", "DPD", { delisId: delisId!, password: password!, depot: depot!, sandbox: fd.get("sandbox") === "on", shipper } satisfies import("@/modules/shipping/dpd/adapter").DpdCredentials);
  go("/settings", "msg", tr("m.carrierSaved", { carrier: "DPD" }));
}

export async function saveShopify(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const shop = str(fd, "shop")?.toLowerCase() ?? "";
  if (!isShopDomain(shop)) go("/settings", "err", t("m.shopInvalid"));
  const accessToken = str(fd, "accessToken"), locationId = str(fd, "locationId");
  const blob = accessToken && locationId ? new Uint8Array(encryptJson({ accessToken, locationId })) : undefined;
  await prismaBase.channel.upsert({
    where: { tenantId_type_externalShopId: { tenantId: ctx.tenantId, type: "SHOPIFY", externalShopId: shop } },
    update: { active: true, ...(blob ? { encryptedCredentials: blob } : {}) },
    create: { tenantId: ctx.tenantId, type: "SHOPIFY", name: shop, externalShopId: shop, ...(blob ? { encryptedCredentials: blob } : {}) },
  });
  go("/settings", "msg", t("m.shopConnected", { shop }));
}

export async function saveWoo(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const host = (str(fd, "shop") ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const secret = str(fd, "secret") ?? "";
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || secret.length < 8) go("/settings", "err", t("m.wooInvalid"));
  await prismaBase.channel.upsert({
    where: { tenantId_type_externalShopId: { tenantId: ctx.tenantId, type: "WOOCOMMERCE", externalShopId: host } },
    update: { active: true, encryptedCredentials: new Uint8Array(encryptJson({ webhookSecret: secret, ...(str(fd, "consumerKey") && str(fd, "consumerSecret") ? { consumerKey: str(fd, "consumerKey"), consumerSecret: str(fd, "consumerSecret") } : {}) })) },
    create: { tenantId: ctx.tenantId, type: "WOOCOMMERCE", name: host, externalShopId: host, encryptedCredentials: new Uint8Array(encryptJson({ webhookSecret: secret, ...(str(fd, "consumerKey") && str(fd, "consumerSecret") ? { consumerKey: str(fd, "consumerKey"), consumerSecret: str(fd, "consumerSecret") } : {}) })) },
  });
  go("/settings", "msg", t("m.wooConnected", { shop: host }));
}

async function savePollChannel(fd: FormData, type: "EBAY" | "AMAZON") {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const clientId = str(fd, "clientId") ?? "", clientSecret = str(fd, "clientSecret") ?? "", refreshToken = str(fd, "refreshToken") ?? "";
  const marketplaceIds = (str(fd, "marketplaces") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!clientId || !clientSecret || !refreshToken || (type === "AMAZON" && !marketplaceIds.length)) go("/settings", "err", t("m.channelInvalid"));
  const creds = type === "EBAY" ? { clientId, clientSecret, refreshToken } : { clientId, clientSecret, refreshToken, marketplaceIds };
  const key = type === "EBAY" ? "ebay" : "amazon";
  const blob = new Uint8Array(encryptJson(creds));
  await prismaBase.channel.upsert({
    where: { tenantId_type_externalShopId: { tenantId: ctx.tenantId, type, externalShopId: key } },
    update: { active: true, encryptedCredentials: blob },
    create: { tenantId: ctx.tenantId, type, name: type === "EBAY" ? "eBay" : "Amazon", externalShopId: key, encryptedCredentials: blob },
  });
  go("/settings", "msg", t("m.channelConnected", { name: type === "EBAY" ? "eBay" : "Amazon" }));
}
export async function saveShopware(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const baseUrl = (str(fd, "baseUrl") ?? "").replace(/\/+$/, ""), clientId = str(fd, "clientId") ?? "", clientSecret = str(fd, "clientSecret") ?? "";
  let host = "";
  try { const u = new URL(baseUrl); if (u.protocol !== "https:") throw new Error("https"); host = u.host; } catch { go("/settings", "err", t("m.channelInvalid")); }
  if (!clientId || !clientSecret) go("/settings", "err", t("m.channelInvalid"));
  const blob = new Uint8Array(encryptJson({ baseUrl, clientId, clientSecret }));
  await prismaBase.channel.upsert({
    where: { tenantId_type_externalShopId: { tenantId: ctx.tenantId, type: "SHOPWARE", externalShopId: host } },
    update: { active: true, encryptedCredentials: blob },
    create: { tenantId: ctx.tenantId, type: "SHOPWARE", name: host, externalShopId: host, encryptedCredentials: blob },
  });
  go("/settings", "msg", t("m.channelConnected", { name: "Shopware" }));
}
async function upsertPoll(tenantId: string, type: "KAUFLAND" | "OTTO" | "ETSY", name: string, creds: unknown) {
  const blob = new Uint8Array(encryptJson(creds));
  await prismaBase.channel.upsert({
    where: { tenantId_type_externalShopId: { tenantId, type, externalShopId: type.toLowerCase() } },
    update: { active: true, encryptedCredentials: blob },
    create: { tenantId, type, name, externalShopId: type.toLowerCase(), encryptedCredentials: blob },
  });
}
export async function saveKaufland(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const clientKey = str(fd, "clientKey") ?? "", secretKey = str(fd, "secretKey") ?? "";
  if (!clientKey || !secretKey) go("/settings", "err", t("m.channelInvalid"));
  await upsertPoll(ctx.tenantId, "KAUFLAND", "Kaufland", { clientKey, secretKey });
  go("/settings", "msg", t("m.channelConnected", { name: "Kaufland" }));
}
export async function saveOtto(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const username = str(fd, "username") ?? "", password = str(fd, "password") ?? "";
  const ten = await prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId } });
  const a = ten.address as { postalCode?: string; city?: string } | null;
  if (!username || !password) go("/settings", "err", t("m.channelInvalid"));
  if (!a?.postalCode || !a.city) go("/settings", "err", t("m.needAddress"));
  await upsertPoll(ctx.tenantId, "OTTO", "OTTO Market", { username, password, sandbox: fd.get("sandbox") === "on", shipFrom: { city: a!.city!, zipCode: a!.postalCode!, countryCode: ten.country } });
  go("/settings", "msg", t("m.channelConnected", { name: "OTTO" }));
}
export async function saveEtsy(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  const apiKey = str(fd, "apiKey") ?? "", refreshToken = str(fd, "refreshToken") ?? "", shopId = str(fd, "shopId") ?? "";
  const tax = Number(str(fd, "defaultTaxBp") ?? "1900");
  if (!apiKey || !refreshToken || !/^\d{1,15}$/.test(shopId) || ![0, 700, 1900].includes(tax)) go("/settings", "err", t("m.channelInvalid"));
  await upsertPoll(ctx.tenantId, "ETSY", "Etsy", { apiKey, refreshToken, shopId, defaultTaxBp: tax });
  go("/settings", "msg", t("m.channelConnected", { name: "Etsy" }));
}
export async function saveSsoAction(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  try {
    const { configureSso } = await import("@/modules/auth/sso-service");
    await configureSso({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, issuer: str(fd, "issuer") ?? "", clientId: str(fd, "clientId") ?? "", clientSecret: str(fd, "clientSecret") ?? undefined, domains: (str(fd, "domains") ?? "").split(/[\s,;]+/), jit: fd.get("jit") === "on", enabled: fd.get("enabled") === "on" });
  } catch (e) { if (isRedirect(e)) throw e; go("/settings", "err", errorText(e, t)); }
  go("/settings", "msg", t("m.ssoSaved"));
}
export async function saveEbay(fd: FormData) { return savePollChannel(fd, "EBAY"); }
export async function saveAmazon(fd: FormData) { return savePollChannel(fd, "AMAZON"); }

export async function invite(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  const role = str(fd, "role");
  if (role !== "ADMIN" && role !== "MEMBER" && role !== "ACCOUNTANT_READONLY") go("/settings", "err", t("m.roleInvalid"));
  try {
    const tenant = await prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId }, select: { plan: true } });
    const r = await inviteMember({
      tenantId: ctx.tenantId, actorId: ctx.userId, actorRole: ctx, plan: tenant.plan,
      input: { email: str(fd, "email") ?? "", role: role as "ADMIN" | "MEMBER" | "ACCOUNTANT_READONLY" },
    });
    const { headers } = await import("next/headers");
    const email = (str(fd, "email") ?? "").toLowerCase();
    const link = `${process.env.APP_URL ?? `https://${(await headers()).get("host") ?? ""}`}/invite/${r.token}`;
    let sent = false;
    try { await emailSender.send({ to: email, subject: t("auth.invite.mail.subject"), text: t("auth.invite.mail.body", { link }) }); sent = true; } catch (e) { console.error("invite mail failed", String(e)); }
    go("/settings", "msg", sent ? t("m.inviteSent", { email }) : t("m.inviteLink", { link }));
  } catch (e) {
    if (isRedirect(e)) throw e;
    go("/settings", "err", errorText(e, t));
  }
}

const INC = "/incidents";
export async function retryIncidentAction(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  try {
    const { retryNow } = await import("@/modules/ops/incident-service");
    const { webRecoveryDeps } = await import("@/modules/ops/runtime");
    await retryNow({ tenantId: ctx.tenantId, id: str(fd, "id") ?? "", deps: webRecoveryDeps() });
  } catch (e) { go(INC, "err", errorText(e, t)); }
  go(INC, "msg", t("m.incRetried"));
}
export async function ignoreIncidentAction(fd: FormData) {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  try {
    const { ignoreIncident } = await import("@/modules/ops/incident-service");
    await ignoreIncident({ tenantId: ctx.tenantId, userId: ctx.userId, id: str(fd, "id") ?? "" });
  } catch (e) { go(INC, "err", errorText(e, t)); }
  go(INC, "msg", t("m.incIgnored"));
}

// ───────── Einkauf ─────────
const PU = "/purchasing";
const eurosToCents = (v: string | null) => (v === null ? NaN : Math.round(Number(v.replace(",", ".")) * 100));
async function puRun(fn: (a: { tenantId: string; actorId: string; scope: import("@/modules/core/scope").WhScope }) => Promise<string>, fd?: FormData) {
  void fd;
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  let msg: string;
  try { msg = await fn({ tenantId: ctx.tenantId, actorId: ctx.userId, scope: ctx.whScope }); } catch (e) { if (isRedirect(e)) throw e; return go(PU, "err", errorText(e, t)); }
  go(PU, "msg", msg);
}
export async function saveSupplierAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => {
    const { saveSupplier } = await import("@/modules/purchasing/purchasing-service");
    await saveSupplier({ ...a, id: str(fd, "id") ?? undefined, name: str(fd, "name") ?? "", email: str(fd, "email") ?? undefined, leadTimeDays: num(fd, "leadTimeDays") ?? 7 });
    return t("m.puSaved");
  });
}
export async function setSupplierPriceAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => {
    const { setSupplierPrice } = await import("@/modules/purchasing/purchasing-service");
    await setSupplierPrice({ ...a, supplierId: str(fd, "supplierId") ?? "", sku: str(fd, "sku") ?? "", priceCents: eurosToCents(str(fd, "price")), minOrderQty: num(fd, "moq") ?? 1 });
    return t("m.puSaved");
  });
}
export async function draftPurchasesAction() {
  const t = await tt();
  return puRun(async (a) => {
    const { createDraftsFromSuggestions } = await import("@/modules/purchasing/purchasing-service");
    const r = await createDraftsFromSuggestions(a);
    return t("m.puDrafts", { n: r.created.length, skipped: r.skipped.length ? r.skipped.join(", ") : "–" });
  });
}
export async function orderPoAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => { const { markOrdered } = await import("@/modules/purchasing/purchasing-service"); await markOrdered({ ...a, id: str(fd, "id") ?? "" }); return t("m.puOrdered"); });
}
export async function sendPoAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => { const { sendPurchaseOrder } = await import("@/modules/purchasing/purchasing-service"); await sendPurchaseOrder({ ...a, id: str(fd, "id") ?? "", sender: emailSender }); return t("m.puSent"); });
}
export async function cancelPoAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => { const { cancelOrder } = await import("@/modules/purchasing/purchasing-service"); await cancelOrder({ ...a, id: str(fd, "id") ?? "" }); return t("m.puCancelled"); });
}
export async function receivePoAction(fd: FormData) {
  const t = await tt();
  return puRun(async (a) => {
    const { receiveOrder } = await import("@/modules/purchasing/purchasing-service");
    const lines: { itemId: string; qty: number }[] = [];
    fd.forEach((v, k) => { if (k.startsWith("q_") && typeof v === "string" && v.trim()) lines.push({ itemId: k.slice(2), qty: Number(v) }); });
    await receiveOrder({ ...a, id: str(fd, "id") ?? "", lines });
    return t("m.puReceived");
  });
}

// ───────── Dört göz ─────────
export async function decideApprovalAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  const decision = str(fd, "decision") === "reject" ? "reject" : "approve";
  try {
    const { decideAction } = await import("@/modules/agent/agent");
    const r = await decideAction({ ctx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, whScope: ctx.whScope, deps: { wormStorage, emailSender } }, id: str(fd, "id") ?? "", decision, via: "click" });
    go("/approvals", "msg", r.status === "REJECTED" ? t("agent.rejected") : r.status === "AWAITING_SECOND" ? t("agent.awaitingSecond") : r.message ? t(r.message.key, r.message.params) : "OK");
  } catch (e) { if (isRedirect(e)) throw e; go("/approvals", "err", errorText(e, t)); }
}
export async function setFourEyesAction(fd: FormData) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  try {
    const v = (str(fd, "euros") ?? "").trim();
    const { setFourEyes } = await import("@/modules/agent/four-eyes");
    await setFourEyes({ tenantId: ctx.tenantId, actorId: ctx.userId, cents: v === "" ? null : Math.round(Number(v.replace(",", ".")) * 100) });
    go("/account", "msg", t("m.requireMfaSet"));
  } catch (e) { if (isRedirect(e)) throw e; go("/account", "err", errorText(e, t)); }
}

// ───── Özel roller ─────
async function roleRun(fn: (a: { tenantId: string; actorId: string; actor: import("@/modules/core/rbac").Actor }) => Promise<string>) {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  let msg: string;
  try { msg = await fn({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx }); } catch (e) { if (isRedirect(e)) throw e; return go("/settings", "err", errorText(e, t)); }
  go("/settings", "msg", msg);
}
export async function saveRoleAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => {
    const { saveCustomRole } = await import("@/modules/core/roles-service");
    await saveCustomRole({ ...a, id: str(fd, "id") ?? undefined, name: str(fd, "name") ?? "", permissions: fd.getAll("perm").map(String) });
    return t("m.roleSaved");
  });
}
export async function deleteRoleAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { deleteCustomRole } = await import("@/modules/core/roles-service"); await deleteCustomRole({ ...a, id: str(fd, "id") ?? "" }); return t("m.roleDeleted"); });
}
export async function setMemberRoleAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => {
    const { setMemberRole } = await import("@/modules/core/roles-service");
    const v = str(fd, "role") ?? "";
    await setMemberRole({ ...a, userId: str(fd, "userId") ?? "", to: v.startsWith("custom:") ? { customRoleId: v.slice(7) } : { system: v as "ADMIN" | "MEMBER" | "ACCOUNTANT_READONLY" } });
    return t("m.roleAssigned");
  });
}
export async function setMemberWarehousesAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => {
    const { setMemberWarehouses } = await import("@/modules/core/roles-service");
    await setMemberWarehouses({ ...a, userId: str(fd, "userId") ?? "", warehouseIds: fd.getAll("wh").map(String) });
    return t("m.whScopeSaved");
  });
}

// ───── Tekrarlayan fatura ─────
async function recRun(fn: (a: { tenantId: string; actorId: string }) => Promise<string>) {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  let msg: string;
  try { msg = await fn({ tenantId: ctx.tenantId, actorId: ctx.userId }); } catch (e) { if (isRedirect(e)) throw e; return go("/recurring", "err", errorText(e, t)); }
  go("/recurring", "msg", msg);
}
export async function createRecurringAction(fd: FormData) {
  const t = await tt();
  return recRun(async (a) => {
    const { createRecurring } = await import("@/modules/recurring/recurring-service");
    const lines = [0, 1, 2].map((i) => ({ name: str(fd, `n${i}`) ?? "", quantity: num(fd, `q${i}`) ?? 0, unitPriceCents: Math.round((num(fd, `p${i}`) ?? NaN) * 100), taxRateBp: Math.round((num(fd, `x${i}`) ?? 19) * 100) })).filter((l) => l.name);
    const first = new Date(`${str(fd, "first") ?? ""}T00:00:00Z`);
    if (Number.isNaN(first.getTime())) throw new AppError("recur_past");
    await createRecurring({ ...a, customerId: str(fd, "customerId") ?? "", name: str(fd, "name") ?? "", interval: (str(fd, "interval") ?? "MONTHLY") as "MONTHLY", firstRun: first, autoEmail: fd.get("autoEmail") === "on", lines });
    return t("m.recCreated");
  });
}
export async function toggleRecurringAction(fd: FormData) {
  const t = await tt();
  return recRun(async (a) => { const { setRecurringActive } = await import("@/modules/recurring/recurring-service"); await setRecurringActive({ ...a, id: str(fd, "id") ?? "", active: fd.get("active") === "1" }); return t("m.recUpdated"); });
}
export async function deleteRecurringAction(fd: FormData) {
  const t = await tt();
  return recRun(async (a) => { const { deleteRecurring } = await import("@/modules/recurring/recurring-service"); await deleteRecurring({ ...a, id: str(fd, "id") ?? "" }); return t("m.recUpdated"); });
}

// ───── API anahtarları ─────
export interface ApiKeyState { key?: string; error?: string }
/** useActionState ile çağrılır: düz anahtar URL/çerezden değil doğrudan yanıttan gösterilir (bir kez). */
export async function createApiKeyAction(_prev: ApiKeyState, fd: FormData): Promise<ApiKeyState> {
  const ctx = await requirePerm("team:manage");
  const t = await tt();
  try {
    await assertEmailVerified(ctx.userId);
    const { createApiKey } = await import("@/modules/api/api-keys");
    const exp = str(fd, "expires");
    const r = await createApiKey({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, name: str(fd, "name") ?? "", scopes: fd.getAll("scope").map(String), mcp: fd.get("mcp") === "on", expiresAt: exp ? new Date(`${exp}T23:59:59Z`) : null });
    return { key: r.key };
  } catch (e) { if (isRedirect(e)) throw e; return { error: errorText(e, t) }; }
}
export async function revokeApiKeyAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { revokeApiKey } = await import("@/modules/api/api-keys"); await revokeApiKey({ ...a, id: str(fd, "id") ?? "" }); return t("m.keyRevoked"); });
}

// ───── Giden webhook'lar ─────
export interface WebhookState { secret?: string; error?: string }
export async function createWebhookAction(_prev: WebhookState, fd: FormData): Promise<WebhookState> {
  const ctx = await requirePerm("channels:manage");
  const t = await tt();
  try {
    await assertEmailVerified(ctx.userId);
    const { createEndpoint } = await import("@/modules/webhooks/service");
    const r = await createEndpoint({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, url: str(fd, "url") ?? "", events: fd.getAll("event").map(String) });
    return { secret: r.secret };
  } catch (e) { if (isRedirect(e)) throw e; return { error: errorText(e, t) }; }
}
export async function deleteWebhookAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { deleteEndpoint } = await import("@/modules/webhooks/service"); await deleteEndpoint({ ...a, id: str(fd, "id") ?? "" }); return t("m.whDeleted"); });
}
export async function toggleWebhookAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { setEndpointActive } = await import("@/modules/webhooks/service"); await setEndpointActive({ ...a, id: str(fd, "id") ?? "", active: fd.get("active") === "1" }); return t("m.whToggled"); });
}
export async function testWebhookAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => {
    const { emitEvent } = await import("@/modules/webhooks/service");
    const id = str(fd, "id") ?? "";
    const ep = await prismaBase.webhookEndpoint.findFirst({ where: { id, tenantId: a.tenantId }, select: { id: true } });
    if (!ep) throw new AppError("not_found");
    await emitEvent({ tenantId: a.tenantId, type: "webhook.test", entityId: id, onlyEndpointId: id, data: { message: "ping" } });
    return t("m.whTest");
  });
}

// ───── Fiyat grupları, maliyet, elle sipariş ─────
async function priceRun(path: string, perm: "stock:write" | "orders:write", fn: (a: { tenantId: string; actorId: string; actor: import("@/modules/core/rbac").Actor }) => Promise<string>) {
  const ctx = await requirePerm(perm);
  const t = await tt();
  let msg: string;
  try { msg = await fn({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx }); } catch (e) { if (isRedirect(e)) throw e; return go(path, "err", errorText(e, t)); }
  go(path, "msg", msg);
}
const pct2bp = (v: number | null | undefined) => Math.round((v ?? NaN) * 100);
export async function savePriceGroupAction(fd: FormData) {
  const t = await tt();
  return priceRun("/pricing", "stock:write", async (a) => { const { savePriceGroup } = await import("@/modules/pricing/pricing-service"); await savePriceGroup({ ...a, name: str(fd, "name") ?? "", discountBp: pct2bp(num(fd, "discount") ?? 0) }); return t("m.pgSaved"); });
}
export async function deletePriceGroupAction(fd: FormData) {
  const t = await tt();
  return priceRun("/pricing", "stock:write", async (a) => { const { deletePriceGroup } = await import("@/modules/pricing/pricing-service"); await deletePriceGroup({ ...a, id: str(fd, "id") ?? "" }); return t("m.pgDeleted"); });
}
export async function setTierAction(fd: FormData) {
  const t = await tt();
  return priceRun("/pricing", "stock:write", async (a) => { const { setTier } = await import("@/modules/pricing/pricing-service"); await setTier({ ...a, groupId: str(fd, "groupId") ?? "", sku: str(fd, "sku") ?? "", minQty: num(fd, "minQty") ?? NaN, priceCents: eurosToCents(str(fd, "price")) }); return t("m.tierSaved"); });
}
export async function removeTierAction(fd: FormData) {
  const t = await tt();
  return priceRun("/pricing", "stock:write", async (a) => { const { removeTier } = await import("@/modules/pricing/pricing-service"); await removeTier({ ...a, id: str(fd, "id") ?? "" }); return t("m.tierRemoved"); });
}
export async function assignCustomerGroupAction(fd: FormData) {
  const t = await tt();
  return priceRun("/customers", "orders:write", async (a) => { const { assignCustomerGroup } = await import("@/modules/pricing/pricing-service"); await assignCustomerGroup({ ...a, customerId: str(fd, "customerId") ?? "", groupId: str(fd, "groupId") || null }); return t("m.custGroup"); });
}
export async function setCostAction(fd: FormData) {
  const t = await tt();
  return priceRun("/products", "stock:write", async (a) => { const { setProductCost } = await import("@/modules/pricing/pricing-service"); const v = str(fd, "cost"); await setProductCost({ ...a, sku: str(fd, "sku") ?? "", costCents: v ? eurosToCents(v) : null }); return t("m.costSaved"); });
}
export async function createManualOrderAction(fd: FormData) {
  const ctx = await requirePerm("orders:write");
  const t = await tt();
  let id: string, no: string;
  try {
    const { createManualOrder } = await import("@/modules/orders/manual-order");
    const lines = [0, 1, 2, 3, 4, 5].map((i) => ({ sku: str(fd, `s${i}`) ?? "", quantity: num(fd, `q${i}`) ?? 1 })).filter((l) => l.sku);
    const ship = str(fd, "shipping");
    const r = await createManualOrder({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, customerId: str(fd, "customerId") ?? "", lines, shippingCents: ship ? eurosToCents(ship) : 0, paid: fd.get("paid") === "on" });
    if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: ctx.tenantId, skus: r.affectedSkus }).catch(() => undefined);
    id = r.orderId; no = r.orderNumber;
  } catch (e) { if (isRedirect(e)) throw e; return go("/orders/new", "err", errorText(e, t)); }
  go(`/orders/${id}`, "msg", t("m.manualCreated", { no }));
}

// ───── Envanter sayımı ─────
async function countRun(path: string, fn: (a: { tenantId: string; actorId: string; actor: import("@/modules/core/rbac").Actor; scope: import("@/modules/core/scope").WhScope }) => Promise<string>) {
  const ctx = await requirePerm("stock:write");
  const t = await tt();
  let msg: string;
  try { msg = await fn({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, scope: ctx.whScope }); } catch (e) { if (isRedirect(e)) throw e; return go(path, "err", errorText(e, t)); }
  go(path, "msg", msg);
}
export async function startCountAction(fd: FormData) {
  const t = await tt();
  const ctx = await requirePerm("stock:write");
  let id: string;
  try { const { startCount } = await import("@/modules/stock/count-service"); id = await startCount({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, scope: ctx.whScope, warehouseId: str(fd, "warehouseId") ?? "" }); } catch (e) { if (isRedirect(e)) throw e; return go("/inventory", "err", errorText(e, t)); }
  go(`/inventory/${id}`, "msg", t("m.invStarted"));
}
function readCounts(fd: FormData) {
  return Array.from(fd as unknown as Iterable<[string, FormDataEntryValue]>).filter(([k]) => k.startsWith("c:")).map(([k, v]) => {
    const raw = String(v).trim();
    return { productId: k.slice(2), counted: raw === "" ? null : Number(raw) };
  });
}
export async function saveCountsAction(fd: FormData) {
  const t = await tt();
  const id = str(fd, "countId") ?? "";
  return countRun(`/inventory/${id}`, async (a) => { const { saveCounts } = await import("@/modules/stock/count-service"); await saveCounts({ ...a, countId: id, entries: readCounts(fd) }); return t("m.invSaved"); });
}
export async function applyCountAction(fd: FormData) {
  const t = await tt();
  const id = str(fd, "countId") ?? "";
  const ctx = await requirePerm("stock:write");
  try {
    const { saveCounts, applyCount } = await import("@/modules/stock/count-service");
    const a = { tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, scope: ctx.whScope, countId: id };
    await saveCounts({ ...a, entries: readCounts(fd) }); // ekrandaki son değerler önce kaydedilir
    const r = await applyCount(a);
    if (r.affectedSkus.length) await pushStockQueue.add("push", { tenantId: ctx.tenantId, skus: r.affectedSkus }).catch(() => undefined);
    return go("/inventory", "msg", t("m.invApplied", { changed: r.changed, net: r.netUnits }));
  } catch (e) { if (isRedirect(e)) throw e; return go(`/inventory/${id}`, "err", errorText(e, t)); }
}
export async function cancelCountAction(fd: FormData) {
  const t = await tt();
  const id = str(fd, "countId") ?? "";
  return countRun("/inventory", async (a) => { const { cancelCount } = await import("@/modules/stock/count-service"); await cancelCount({ ...a, countId: id }); return t("m.invCancelled"); });
}

// ───── Özel sipariş durumları ─────
export async function saveCustomStatusAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { saveCustomStatus } = await import("@/modules/orders/custom-status"); await saveCustomStatus({ ...a, name: str(fd, "name") ?? "", color: str(fd, "color") ?? "gray" }); return t("m.csSaved"); });
}
export async function deleteCustomStatusAction(fd: FormData) {
  const t = await tt();
  return roleRun(async (a) => { const { deleteCustomStatus } = await import("@/modules/orders/custom-status"); await deleteCustomStatus({ ...a, id: str(fd, "id") ?? "" }); return t("m.csDeleted"); });
}
export async function setOrderCustomStatusAction(fd: FormData) {
  const ctx = await requirePerm("orders:write");
  const t = await tt();
  const id = str(fd, "orderId") ?? "";
  try { const { setOrderCustomStatus } = await import("@/modules/orders/custom-status"); await setOrderCustomStatus({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, orderId: id, statusId: str(fd, "statusId") || null }); } catch (e) { if (isRedirect(e)) throw e; return go(`/orders/${id}`, "err", errorText(e, t)); }
  go(`/orders/${id}`, "msg", t("m.csSet"));
}

// ───── Döviz kurları ─────
export async function saveFxRateAction(fd: FormData) {
  const ctx = await requirePerm("invoices:issue");
  const t = await tt();
  try {
    const { setManualRate } = await import("@/modules/fx/fx-service");
    await setManualRate({ tenantId: ctx.tenantId, actorId: ctx.userId, actor: ctx, currency: str(fd, "currency") ?? "", rate: num(fd, "rate") ?? NaN, date: new Date(`${str(fd, "date") ?? ""}T00:00:00Z`) });
  } catch (e) { if (isRedirect(e)) throw e; return go("/invoices", "err", errorText(e, t)); }
  go("/invoices", "msg", t("m.fxSaved"));
}

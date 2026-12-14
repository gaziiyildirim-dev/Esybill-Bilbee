import { levelScopeWhere } from "../core/scope";
import { z } from "zod";
import { prismaBase, tenantDb } from "../core/tenant-db";
import { AppError } from "../core/errors";
import { formatEur } from "../invoicing/format";
import { issueInvoiceForOrder } from "../invoicing/issue";
import { createDocumentForOrder } from "../documents/document-service";
import { sendInvoiceEmail } from "../email/email-service";
import { runDunning } from "../payments/dunning-service";
import { loadOpenInvoices } from "../payments/payment-service";
import { transferStock, receiveStockBySku } from "../stock/warehouse-service";
import { markPacked } from "../orders/pack-service";
import { addTag } from "../orders/tags";
import { addNote } from "./memory";
import { marginReport } from "../pricing/margin-service";
import { ELIGIBLE, MAX_PER_DAY_CAP, PolicyCondition } from "./policy";
import type { AgentCtx, AgentTool } from "./types";

/** Şemadan girdi tipini çıkarır; kayıt listesinde tip-güvenli, dışarıya AgentTool<unknown>. */
function tool<S extends z.ZodTypeAny>(t: Omit<AgentTool<z.output<S>>, "schema"> & { schema: S }): AgentTool<unknown> {
  return t as unknown as AgentTool<unknown>;
}

const ORDER_STATUS = ["NEW", "CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"] as const;
const orderNo = z.string().trim().min(1).max(60);

async function orderByNumber(c: AgentCtx, no: string) {
  const o = await tenantDb(c.tenantId).order.findFirst({ where: { orderNumber: no }, include: { customer: { select: { name: true, email: true } }, invoices: { select: { id: true, number: true, kind: true, grossCents: true } }, items: true } });
  if (!o) throw new AppError("not_found");
  return o;
}
async function warehouseByName(c: AgentCtx, name: string) {
  const w = await tenantDb(c.tenantId).warehouse.findFirst({ where: { name: { equals: name.trim(), mode: "insensitive" } } });
  if (!w) throw new AppError("not_found");
  return w;
}

const readTools: AgentTool<unknown>[] = [
  tool({
    name: "search_orders", kind: "read", perm: "orders:read",
    description: "Search orders. Filters are optional: free text (order number or customer name), status, tag. Returns up to `limit` newest orders.",
    schema: z.object({ query: z.string().max(80).optional(), status: z.enum(ORDER_STATUS).optional(), tag: z.string().max(30).optional(), limit: z.number().int().min(1).max(20).default(10) }),
    async run(c, i) {
      const rows = await tenantDb(c.tenantId).order.findMany({
        where: { ...(i.status ? { status: i.status } : {}), ...(i.tag ? { tags: { has: i.tag } } : {}), ...(i.query ? { OR: [{ orderNumber: { contains: i.query, mode: "insensitive" } }, { customer: { name: { contains: i.query, mode: "insensitive" } } }] } : {}) },
        orderBy: { placedAt: "desc" }, take: i.limit, include: { customer: { select: { name: true } }, invoices: { select: { kind: true, number: true } } },
      });
      return rows.map((o) => ({ orderNumber: o.orderNumber, status: o.status, paymentStatus: o.paymentStatus, customer: o.customer?.name ?? null, total: formatEur(o.totalCents), tags: o.tags, invoice: o.invoices.find((x) => x.kind === "INVOICE")?.number ?? null }));
    },
  }),
  tool({
    name: "get_order", kind: "read", perm: "orders:read",
    description: "Full details of one order by its order number: items, customer, invoices, status.",
    schema: z.object({ orderNumber: orderNo }),
    async run(c, i) {
      const o = await orderByNumber(c, i.orderNumber);
      return { orderNumber: o.orderNumber, status: o.status, paymentStatus: o.paymentStatus, placedAt: o.placedAt.toISOString().slice(0, 10), customer: o.customer, total: formatEur(o.totalCents), tags: o.tags, items: o.items.map((x) => ({ sku: x.sku, name: x.name, quantity: x.quantity })), invoices: o.invoices.map((x) => ({ number: x.number, kind: x.kind, gross: formatEur(x.grossCents) })) };
    },
  }),
  tool({
    name: "find_customers", kind: "read", perm: "orders:read",
    description: "Find customers by name, company or email.",
    schema: z.object({ query: z.string().trim().min(2).max(80) }),
    async run(c, i) {
      const rows = await tenantDb(c.tenantId).customer.findMany({ where: { OR: [{ name: { contains: i.query, mode: "insensitive" } }, { company: { contains: i.query, mode: "insensitive" } }, { email: { contains: i.query, mode: "insensitive" } }] }, take: 10, include: { _count: { select: { orders: true } } } });
      return rows.map((x) => ({ name: x.name, company: x.company, email: x.email, orders: x._count.orders }));
    },
  }),
  tool({
    name: "stock_status", kind: "read", perm: "stock:read",
    description: "Stock for one SKU, or (lowOnly=true) all products at or below their minimum stock.",
    schema: z.object({ sku: z.string().max(80).optional(), lowOnly: z.boolean().default(false) }),
    async run(c, i) {
      const db = tenantDb(c.tenantId);
      const products = await db.product.findMany({ where: i.sku ? { sku: i.sku } : {}, take: 500, orderBy: { sku: "asc" } });
      const levels = await db.stockLevel.findMany({ where: { productId: { in: products.map((p) => p.id) }, ...levelScopeWhere(c.whScope) } });
      const rows = products.map((p) => {
        const ls = levels.filter((l) => l.productId === p.id);
        const onHand = ls.reduce((s, l) => s + l.onHand, 0), reserved = ls.reduce((s, l) => s + l.reserved, 0);
        return { sku: p.sku, name: p.name, onHand, reserved, available: onHand - reserved, minStock: p.minStock };
      });
      const out = i.lowOnly ? rows.filter((r) => r.minStock > 0 && r.available <= r.minStock) : rows;
      return out.slice(0, 30);
    },
  }),
  tool({
    name: "receivables_summary", kind: "read", perm: "invoices:read",
    description: "Open (unpaid) invoices: total open amount and the oldest overdue ones.",
    schema: z.object({}),
    async run(c) {
      const open = await loadOpenInvoices(c.tenantId);
      const now = Date.now();
      const overdue = open.filter((o) => o.dueDate && o.dueDate.getTime() < now).sort((a, b) => a.dueDate!.getTime() - b.dueDate!.getTime());
      return { openCount: open.length, openTotal: formatEur(open.reduce((s, o) => s + o.openCents, 0)), overdueCount: overdue.length, overdueTotal: formatEur(overdue.reduce((s, o) => s + o.openCents, 0)), oldestOverdue: overdue.slice(0, 8).map((o) => ({ number: o.number, customer: o.buyerName, open: formatEur(o.openCents), due: o.dueDate!.toISOString().slice(0, 10) })) };
    },
  }),
  tool({
    name: "briefing", kind: "read", perm: "orders:read",
    description: "Proactive status briefing: overdue invoices, orders waiting, unpaid orders, low stock, pending confirmations, autopilot activity. Use for 'what is going on today?'.",
    schema: z.object({}),
    async run(c) {
      const { buildBriefing } = await import("./briefing");
      return (await buildBriefing({ tenantId: c.tenantId, userId: c.userId, role: c.role, perms: c.perms, ctx: c })).map((i) => ({ topic: i.key, ...i.params }));
    },
  }),
  tool({
    name: "list_incidents", kind: "read", perm: "orders:read",
    description: "List operational incidents (failed channel syncs, failed webhooks): what failed, cause category, status (OPEN = auto-retrying, NEEDS_HUMAN, RESOLVED = verified fixed), attempts, and whether the same kind was fixed automatically before. Use to answer 'why is X not syncing' and to find the id for retry_incident.",
    schema: z.object({ includeResolved: z.boolean().optional() }),
    async run(c, i) {
      const { knownFix } = await import("../ops/incident-service");
      const rows = await tenantDb(c.tenantId).incident.findMany({ where: i.includeResolved ? {} : { status: { in: ["OPEN", "NEEDS_HUMAN"] } }, orderBy: { lastSeenAt: "desc" }, take: 20 });
      const chans = await tenantDb(c.tenantId).channel.findMany({ where: { id: { in: rows.filter((r) => r.kind === "CHANNEL_SYNC").map((r) => r.entityId) } }, select: { id: true, name: true } });
      const name = new Map(chans.map((x) => [x.id, x.name]));
      return Promise.all(rows.map(async (r) => ({ id: r.id, kind: r.kind, what: name.get(r.entityId) ?? r.entityId.slice(0, 8), category: r.category, status: r.status, message: r.message, attempts: r.attempts, occurrences: r.occurrences, lastSeen: r.lastSeenAt.toISOString(), previouslyFixedAutomatically: (await knownFix(c.tenantId, r.kind, r.category))?.times ?? 0 })));
    },
  }),
  tool({
    name: "reorder_suggestions", kind: "read", perm: "stock:read",
    description: "Products that should be reordered (based on the last 30 days of shipments, lead time, safety stock, stock already on order): daily sales rate, available, incoming, suggested quantity, urgency, cheapest supplier. Simple moving average: NO seasonality or campaigns; say so when relevant.",
    schema: z.object({}),
    async run(c) {
      const { loadSuggestions } = await import("../purchasing/purchasing-service");
      return (await loadSuggestions(c.tenantId)).slice(0, 25).map((s) => ({ sku: s.sku, name: s.name, available: s.available, incoming: s.incoming, perDay: Math.round(s.dailyRate * 10) / 10, qty: s.qty, urgency: s.urgency, supplier: s.supplier, unitCost: s.unitCents == null ? null : formatEur(s.unitCents), leadTimeDays: s.leadTimeDays }));
    },
  }),
  tool({
    name: "compare_suppliers", kind: "read", perm: "stock:read",
    description: "Compare suppliers for one SKU: net unit price (cheapest first), minimum order quantity, lead time.",
    schema: z.object({ sku: z.string().trim().min(1).max(80) }),
    async run(c, i) {
      const { compareSuppliers } = await import("../purchasing/purchasing-service");
      return (await compareSuppliers(c.tenantId, i.sku)).map((r) => ({ supplier: r.supplier, unitCost: formatEur(r.priceCents), minOrderQty: r.minOrderQty, leadTimeDays: r.leadTimeDays }));
    },
  }),
  tool({
    name: "list_autopilot", kind: "read", perm: "orders:read",
    description: "List autopilot policies (standing pre-approvals): name, tool, mode (SHADOW = proposes only, AUTO = runs by itself, PAUSED), approvals so far, executed total, expiry.",
    schema: z.object({}),
    async run(c) {
      const rows = await prismaBase.agentPolicy.findMany({ where: { tenantId: c.tenantId }, orderBy: { createdAt: "desc" }, take: 30 });
      return rows.map((p) => ({ name: p.name, tool: p.tool, mode: p.mode, approvals: p.approvals, executedTotal: p.executedTotal, maxPerDay: p.maxPerDay, expires: p.expiresAt.toISOString().slice(0, 10), pausedReason: p.pausedReason }));
    },
  }),
  tool({
    name: "pause_autopilot", kind: "read", perm: "invoices:issue",
    description: "SAFE STOP, executes immediately (it can only reduce risk): pause all autopilot policies. Use when the user says stop/pause autopilot.",
    schema: z.object({}),
    async run(c) {
      const { pauseAllPolicies } = await import("./policy");
      return { paused: await pauseAllPolicies({ tenantId: c.tenantId, userId: c.userId, role: c.role, perms: c.perms }) };
    },
  }),
  tool({
    name: "sales_summary", kind: "read", perm: "invoices:read",
    description: "Invoiced gross revenue (invoices minus credit notes) for the last N days.",
    schema: z.object({ days: z.number().int().min(1).max(366).default(30) }),
    async run(c, i) {
      const since = new Date(Date.now() - i.days * 86400000);
      const rows = await tenantDb(c.tenantId).invoice.findMany({ where: { issueDate: { gte: since }, status: "ISSUED" }, select: { kind: true, grossCents: true, currency: true, grossCentsEur: true } });
      const inv = rows.filter((r) => r.kind === "INVOICE"), cn = rows.filter((r) => r.kind === "CREDIT_NOTE");
      const sum = (a: { grossCents: number; currency: string; grossCentsEur: number | null }[]) => a.reduce((s, r) => s + (r.currency === "EUR" ? r.grossCents : r.grossCentsEur ?? 0), 0); // yabancı para: EUR karşılığı
      return { days: i.days, invoices: inv.length, grossInvoiced: formatEur(sum(inv)), creditNotes: cn.length, grossCredited: formatEur(Math.abs(sum(cn))), net: formatEur(sum(inv) + sum(cn)) };
    },
  }),
  tool({
    name: "margin_summary", kind: "read", perm: "invoices:read",
    description: "Net margin report for the last N days: net revenue, margin on items with a known cost price, shipping/fees, contribution, best and worst products, and SKUs without cost price (excluded from margin).",
    schema: z.object({ days: z.number().int().min(1).max(366).default(30) }),
    async run(c, i) {
      const to = new Date(), from = new Date(to.getTime() - i.days * 86400000);
      const r = await marginReport({ tenantId: c.tenantId, from, to });
      const T = r.totals, rows = r.products.filter((p) => p.marginCents !== null);
      const row = (p: (typeof rows)[number]) => ({ sku: p.sku, qty: p.quantity, margin: formatEur(p.marginCents!), marginPct: p.marginPct });
      return { days: i.days, orders: T.orders, netRevenue: formatEur(T.netRevenueCents), itemMargin: formatEur(T.itemMarginCents), marginPct: T.marginPct, shippingNet: formatEur(T.shippingNetCents), shippingCost: formatEur(T.shippingCostCents), channelFees: formatEur(T.channelFeesCents), contribution: formatEur(T.contributionCents), best: rows.slice(0, 5).map(row), worst: rows.slice(-5).reverse().map(row), missingCostSkus: r.missingCost.slice(0, 20) };
    },
  }),
];

const writeTools: AgentTool<unknown>[] = [
  tool({
    name: "retry_incident", kind: "write", perm: "channels:manage",
    description: "Retry the fix for an incident now (channel sync or webhook order) and verify the result. Get the id from list_incidents. Safe: it only repeats the normal sync.",
    schema: z.object({ id: z.string().trim().min(1).max(40) }),
    async preview(c, i) {
      const r = await tenantDb(c.tenantId).incident.findFirst({ where: { id: i.id } });
      if (!r) throw new AppError("not_found");
      if (r.status === "RESOLVED" || r.status === "IGNORED") throw new AppError("incident_closed");
      return [{ label: "agent.f.incident", value: `${r.kind} · ${r.entityId.slice(0, 8)}` }, { label: "agent.f.error", value: r.message.slice(0, 120) }];
    },
    async run(c, i) {
      const { retryNow } = await import("../ops/incident-service");
      const { webRecoveryDeps } = await import("../ops/runtime");
      const r = await tenantDb(c.tenantId).incident.findFirst({ where: { id: i.id } });
      if (!r) throw new AppError("not_found");
      await retryNow({ tenantId: c.tenantId, id: i.id, deps: webRecoveryDeps() });
      return { name: `${r.kind} · ${r.entityId.slice(0, 8)}` };
    },
    done: (r) => ({ key: "agent.done.retry_incident", params: { name: (r as { name: string }).name } }),
  }),
  tool({
    name: "create_purchase_drafts", kind: "write", perm: "stock:write",
    description: "Create DRAFT purchase orders (one per supplier) from the current reorder suggestions. Drafts are not sent to suppliers; a person marks them as ordered. Products without a supplier are skipped.",
    schema: z.object({}),
    async preview(c) {
      const { loadSuggestions } = await import("../purchasing/purchasing-service");
      const s = (await loadSuggestions(c.tenantId)).filter((x) => x.supplierId);
      if (!s.length) throw new AppError("nothing_to_do");
      return [{ label: "agent.f.lines", value: String(s.length) }, ...s.slice(0, 5).map((x) => ({ label: "agent.f.order" as const, value: `${x.sku} × ${x.qty} · ${x.supplier}` }))];
    },
    async amount(c) {
      const { loadSuggestions } = await import("../purchasing/purchasing-service");
      return (await loadSuggestions(c.tenantId)).filter((x) => x.supplierId && x.unitCents != null).reduce((n, x) => n + x.qty * x.unitCents!, 0);
    },
    async run(c) {
      const { createDraftsFromSuggestions } = await import("../purchasing/purchasing-service");
      const r = await createDraftsFromSuggestions({ tenantId: c.tenantId, actorId: c.userId });
      return { n: r.created.length };
    },
    done: (r) => ({ key: "agent.done.create_purchase_drafts", params: { n: (r as { n: number }).n } }),
  }),
  tool({
    name: "add_order_tag", kind: "write", perm: "orders:write",
    description: "Add a tag to an order (e.g. 'VIP', 'urgent').",
    schema: z.object({ orderNumber: orderNo, tag: z.string().trim().min(1).max(30) }),
    async preview(c, i) { const o = await orderByNumber(c, i.orderNumber); addTag(o.tags, i.tag); return [{ label: "agent.f.order", value: o.orderNumber }, { label: "agent.f.tag", value: i.tag }]; },
    async run(c, i) {
      const o = await orderByNumber(c, i.orderNumber);
      await prismaBase.order.updateMany({ where: { id: o.id, tenantId: c.tenantId }, data: { tags: addTag(o.tags, i.tag) } });
      return { orderNumber: o.orderNumber, tag: i.tag };
    },
    done: (r) => ({ key: "agent.done.add_order_tag", params: { no: (r as { orderNumber: string }).orderNumber, tag: (r as { tag: string }).tag } }),
  }),
  tool({
    name: "create_document", kind: "write", perm: "invoices:issue",
    description: "Create a non-tax document for an order: QUOTE, PROFORMA, ORDER_CONFIRMATION or DELIVERY_NOTE (PDF). Not an invoice.",
    schema: z.object({ orderNumber: orderNo, type: z.enum(["QUOTE", "PROFORMA", "ORDER_CONFIRMATION", "DELIVERY_NOTE"]) }),
    async preview(c, i) { const o = await orderByNumber(c, i.orderNumber); return [{ label: "agent.f.order", value: o.orderNumber }, { label: "agent.f.doc", value: i.type }, { label: "agent.f.customer", value: o.customer?.name ?? "–" }]; },
    async run(c, i) { const o = await orderByNumber(c, i.orderNumber); const d = await createDocumentForOrder({ tenantId: c.tenantId, actorId: c.userId, orderId: o.id, type: i.type, storage: c.deps.wormStorage }); return { number: d.number, orderNumber: o.orderNumber }; },
    done: (r) => ({ key: "agent.done.create_document", params: { no: (r as { number: string }).number } }),
  }),
  tool({
    name: "issue_invoice", kind: "write", perm: "invoices:issue", risk: "high",
    description: "Issue the legally binding invoice (GoBD, e-invoice) for an order. IRREVERSIBLE: it can only be cancelled by a credit note.",
    schema: z.object({ orderNumber: orderNo }),
    async preview(c, i) {
      const o = await orderByNumber(c, i.orderNumber);
      if (o.invoices.some((x) => x.kind === "INVOICE")) throw new AppError("order_already_invoiced");
      return [{ label: "agent.f.order", value: o.orderNumber }, { label: "agent.f.customer", value: o.customer?.name ?? "–" }, { label: "agent.f.amount", value: formatEur(o.totalCents) }];
    },
    async amount(c, i) { return (await orderByNumber(c, i.orderNumber)).totalCents; },
    async run(c, i) { const o = await orderByNumber(c, i.orderNumber); const r = await issueInvoiceForOrder({ tenantId: c.tenantId, actorId: c.userId, orderId: o.id, deps: { wormStorage: c.deps.wormStorage } }); return { number: r.number, format: r.format }; },
    done: (r) => ({ key: "agent.done.issue_invoice", params: { no: (r as { number: string }).number } }),
  }),
  tool({
    name: "email_invoice", kind: "write", perm: "invoices:issue", risk: "high",
    description: "Email an issued invoice (PDF) to the customer's address on file. Identify the invoice by its invoice number.",
    schema: z.object({ invoiceNumber: z.string().trim().min(1).max(40) }),
    async preview(c, i) {
      const inv = await tenantDb(c.tenantId).invoice.findFirst({ where: { number: i.invoiceNumber } });
      if (!inv) throw new AppError("not_found");
      const b = inv.buyerSnapshot as { email?: string; name?: string };
      return [{ label: "agent.f.invoice", value: inv.number ?? "" }, { label: "agent.f.email", value: b.email ?? "–" }, { label: "agent.f.amount", value: formatEur(inv.grossCents) }];
    },
    async run(c, i) {
      const inv = await tenantDb(c.tenantId).invoice.findFirst({ where: { number: i.invoiceNumber } });
      if (!inv) throw new AppError("not_found");
      const r = await sendInvoiceEmail({ tenantId: c.tenantId, actorId: c.userId, invoiceId: inv.id, deps: { sender: c.deps.emailSender, wormStorage: c.deps.wormStorage } });
      return { to: r.to, number: i.invoiceNumber };
    },
    done: (r) => ({ key: "agent.done.email_invoice", params: { no: (r as { number: string }).number, to: (r as { to: string }).to } }),
  }),
  tool({
    name: "mark_packed", kind: "write", perm: "shipping:write",
    description: "Mark an order as packed.",
    schema: z.object({ orderNumber: orderNo }),
    async preview(c, i) { const o = await orderByNumber(c, i.orderNumber); if (o.status === "SHIPPED" || o.status === "DELIVERED") throw new AppError("order_shipped"); return [{ label: "agent.f.order", value: o.orderNumber }, { label: "agent.f.customer", value: o.customer?.name ?? "–" }]; },
    async run(c, i) { const o = await orderByNumber(c, i.orderNumber); return markPacked({ tenantId: c.tenantId, actorId: c.userId, orderId: o.id }); },
    done: (r) => ({ key: "agent.done.mark_packed", params: { no: (r as { orderNumber: string }).orderNumber } }),
  }),
  tool({
    name: "receive_stock", kind: "write", perm: "stock:write",
    description: "Book a goods receipt (stock increase) for a SKU. Optional warehouse name; default warehouse otherwise.",
    schema: z.object({ sku: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(1_000_000), warehouse: z.string().max(60).optional() }),
    async preview(c, i) {
      if (!(await tenantDb(c.tenantId).product.findFirst({ where: { sku: i.sku } }))) throw new AppError("not_found");
      const w = i.warehouse ? await warehouseByName(c, i.warehouse) : null;
      return [{ label: "agent.f.sku", value: i.sku }, { label: "agent.f.qty", value: `+${i.quantity}` }, ...(w ? [{ label: "agent.f.to" as const, value: w.name }] : [])];
    },
    async run(c, i) { const w = i.warehouse ? await warehouseByName(c, i.warehouse) : null; await receiveStockBySku({ tenantId: c.tenantId, actorId: c.userId, sku: i.sku, quantity: i.quantity, warehouseId: w?.id, scope: c.whScope }); return { sku: i.sku, quantity: i.quantity }; },
    done: (r) => ({ key: "agent.done.receive_stock", params: { sku: (r as { sku: string }).sku, qty: (r as { quantity: number }).quantity } }),
  }),
  tool({
    name: "transfer_stock", kind: "write", perm: "stock:write",
    description: "Transfer free stock of a SKU between two warehouses (by warehouse name).",
    schema: z.object({ sku: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(1_000_000), from: z.string().max(60), to: z.string().max(60) }),
    async preview(c, i) { const [f, t] = [await warehouseByName(c, i.from), await warehouseByName(c, i.to)]; if (f.id === t.id) throw new AppError("transfer_same"); return [{ label: "agent.f.sku", value: i.sku }, { label: "agent.f.qty", value: String(i.quantity) }, { label: "agent.f.from", value: f.name }, { label: "agent.f.to", value: t.name }]; },
    async run(c, i) { const [f, t] = [await warehouseByName(c, i.from), await warehouseByName(c, i.to)]; await transferStock({ tenantId: c.tenantId, actorId: c.userId, sku: i.sku, fromId: f.id, toId: t.id, quantity: i.quantity, scope: c.whScope }); return { sku: i.sku, quantity: i.quantity, from: f.name, to: t.name }; },
    done: (r) => ({ key: "agent.done.transfer_stock", params: { sku: (r as { sku: string }).sku, qty: (r as { quantity: number }).quantity, from: (r as { from: string }).from, to: (r as { to: string }).to } }),
  }),
  tool({
    name: "remember_note", kind: "write", perm: "orders:read",
    description: "Save a persistent preference/fact the user explicitly asked you to remember (e.g. 'customer X always gets express'). Only when the user says to remember something.",
    schema: z.object({ note: z.string().trim().min(3).max(200) }),
    async preview(_c, i) { return [{ label: "agent.f.note", value: i.note }]; },
    async run(c, i) { return addNote({ tenantId: c.tenantId, userId: c.userId, text: i.note }); },
    done: () => ({ key: "agent.done.remember_note", params: {} }),
  }),
  tool({
    name: "create_autopilot", kind: "write", perm: "invoices:issue",
    description: "Propose an AUTOPILOT policy: a standing rule so the assistant handles a recurring task itself. It ALWAYS starts in SHADOW mode (only proposes, the user confirms each time); an administrator must later promote it to AUTO on screen. Eligible tools: add_order_tag(args.tag), create_document(args.type), issue_invoice, mark_packed, run_dunning (daily). conditions (optional, all must match): shippingCountry, totalCents (cents!), channel, sku, paid.",
    schema: z.object({ name: z.string().trim().min(1).max(80), tool: z.enum(Object.keys(ELIGIBLE) as [string, ...string[]]), args: z.record(z.string(), z.unknown()).optional(), conditions: z.array(PolicyCondition).max(10).default([]), maxPerDay: z.number().int().min(1).max(MAX_PER_DAY_CAP.normal).optional() }),
    async preview(_c, i) {
      return [{ label: "agent.f.name", value: i.name }, { label: "agent.f.rule", value: `${i.tool}${i.args ? " " + JSON.stringify(i.args) : ""}${i.conditions.length ? " · " + i.conditions.map((x) => `${x.field}${"op" in x ? " " + x.op : " ="} ${JSON.stringify(x.value)}`).join(" · ") : ""}` }];
    },
    async run(c, i) {
      const { createPolicy } = await import("./policy");
      const p = await createPolicy({ tenantId: c.tenantId, userId: c.userId, role: c.role, perms: c.perms, name: i.name, tool: i.tool, args: i.args, conditions: i.conditions, maxPerDay: i.maxPerDay });
      return { name: p.name };
    },
    done: (r) => ({ key: "agent.done.create_autopilot", params: { name: (r as { name: string }).name } }),
  }),
  tool({
    name: "run_dunning", kind: "write", perm: "invoices:issue", risk: "high",
    description: "Send payment reminders (Mahnungen) for all overdue invoices that are due for the next dunning level. Emails customers.",
    schema: z.object({}),
    async preview(c) {
      const r = await runDunning({ tenantId: c.tenantId, actorId: c.userId, sender: c.deps.emailSender, dryRun: true });
      if (r.sent.length === 0) throw new AppError("nothing_to_do");
      return [{ label: "agent.f.count", value: String(r.sent.length) }, { label: "agent.f.noEmail", value: String(r.skippedNoEmail.length) }];
    },
    async run(c) { const r = await runDunning({ tenantId: c.tenantId, actorId: c.userId, sender: c.deps.emailSender }); return { sent: r.sent.length, noMail: r.skippedNoEmail.length, failed: r.failed.length }; },
    done: (r) => ({ key: "agent.done.run_dunning", params: { sent: (r as { sent: number }).sent, noMail: (r as { noMail: number }).noMail, failed: (r as { failed: number }).failed } }),
  }),
];

export const TOOLS: AgentTool<unknown>[] = [...readTools, ...writeTools];
export const toolByName = (n: string) => TOOLS.find((t) => t.name === n);

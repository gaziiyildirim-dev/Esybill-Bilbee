/** Genel API şekilleri: iç alanlar (tenantId, snapshot'lar, depolama anahtarları) ASLA dışarı çıkmaz; yalnızca burada tanımlı alanlar. */
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export const orderOut = (o: { id: string; orderNumber: string; externalId: string | null; status: string; paymentStatus: string; currency: string; shippingCents: number; totalCents: number; tags: string[]; placedAt: Date; customerId: string | null; items?: { sku: string; name: string; quantity: number; unitPriceCents: number; taxRateBp: number }[] }) => ({
  id: o.id, number: o.orderNumber, externalId: o.externalId, status: o.status, paymentStatus: o.paymentStatus, currency: o.currency,
  shippingCents: o.shippingCents, totalCents: o.totalCents, tags: o.tags, placedAt: iso(o.placedAt), customerId: o.customerId,
  ...(o.items ? { items: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBp: i.taxRateBp })) } : {}),
});
export const productOut = (p: { id: string; sku: string; name: string; ean: string | null; priceCents: number; minStock: number; active: boolean; weightGrams: number | null }, onHand?: number, reserved?: number) => ({
  id: p.id, sku: p.sku, name: p.name, ean: p.ean, priceCents: p.priceCents, minStock: p.minStock, active: p.active, weightGrams: p.weightGrams,
  ...(onHand !== undefined ? { stock: { onHand, reserved: reserved ?? 0, available: onHand - (reserved ?? 0) } } : {}),
});
export const customerOut = (c: { id: string; name: string; company: string | null; email: string | null; vatId: string | null; billingAddress: unknown }) => ({ id: c.id, name: c.name, company: c.company, email: c.email, vatId: c.vatId, billingAddress: c.billingAddress });
export const invoiceOut = (i: { id: string; number: string | null; kind: string; status: string; issueDate: Date | null; dueDate: Date | null; currency: string; netCents: number; taxCents: number; grossCents: number; paidCents: number; orderId: string | null; customerId: string | null; fxRate?: number | null; grossCentsEur?: number | null; taxCentsEur?: number | null }) => ({
  id: i.id, number: i.number, kind: i.kind, status: i.status, issueDate: iso(i.issueDate), dueDate: iso(i.dueDate), currency: i.currency, netCents: i.netCents, taxCents: i.taxCents, grossCents: i.grossCents, paidCents: i.paidCents, orderId: i.orderId, customerId: i.customerId,
  ...(i.fxRate ? { fxRate: i.fxRate, taxCentsEur: i.taxCentsEur ?? null, grossCentsEur: i.grossCentsEur ?? null } : {}),
});

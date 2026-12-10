import { z } from "zod";
import { prismaBase, tenantDb } from "@/modules/core/tenant-db";
import { appendAudit } from "@/modules/core/audit-service";
import { api, json, pageOut, pageParams } from "@/modules/api/handler";
import { productOut } from "@/modules/api/serialize";

export const runtime = "nodejs";

export const GET = api("stock:read", async (p, req) => {
  const url = new URL(req.url);
  const { limit, cursor } = pageParams(url);
  const sku = url.searchParams.get("sku");
  const db = tenantDb(p.tenantId);
  const rows = await db.product.findMany({ where: sku ? { sku } : {}, orderBy: { id: "asc" }, take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  const page = rows.slice(0, limit);
  const lv = await db.stockLevel.findMany({ where: { productId: { in: page.map((r) => r.id) } } });
  const sum = (id: string) => lv.filter((l) => l.productId === id).reduce((a, l) => ({ o: a.o + l.onHand, r: a.r + l.reserved }), { o: 0, r: 0 });
  return json({ data: page.map((r) => productOut(r, sum(r.id).o, sum(r.id).r)), next_cursor: rows.length > limit ? page[page.length - 1]!.id : null });
});

const Body = z.object({
  sku: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(200),
  priceCents: z.number().int().min(0).max(100_000_000).optional(), ean: z.string().trim().max(32).nullable().optional(),
  minStock: z.number().int().min(0).max(10_000_000).optional(), weightGrams: z.number().int().min(0).max(100_000_000).nullable().optional(), active: z.boolean().optional(),
}).strict();

/** Ürün oluştur/güncelle (SKU'ya göre; idempotent). Stok bu uçla DEĞİŞMEZ → /api/v1/stock/receive. */
export const POST = api("stock:write", async (p, req) => {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: { code: "invalid_body", fields: parsed.error.issues.map((i) => i.path.join(".")) } }, 422);
  const b = parsed.data;
  const { prod, created } = await prismaBase.$transaction(async (tx) => {
    const ex = await tx.product.findFirst({ where: { tenantId: p.tenantId, sku: b.sku } });
    const data = { name: b.name, ...(b.priceCents !== undefined ? { priceCents: b.priceCents } : {}), ...(b.ean !== undefined ? { ean: b.ean } : {}), ...(b.minStock !== undefined ? { minStock: b.minStock } : {}), ...(b.weightGrams !== undefined ? { weightGrams: b.weightGrams } : {}), ...(b.active !== undefined ? { active: b.active } : {}) };
    let prod;
    if (ex) { await tx.product.updateMany({ where: { id: ex.id, tenantId: p.tenantId }, data }); prod = { ...ex, ...data };  }
    else {
      prod = await tx.product.create({ data: { tenantId: p.tenantId, sku: b.sku, ...data } });
      const wh = await tx.warehouse.findFirst({ where: { tenantId: p.tenantId, isDefault: true } });
      if (wh) await tx.stockLevel.create({ data: { tenantId: p.tenantId, productId: prod.id, warehouseId: wh.id, onHand: 0 } });
    }
    await appendAudit(tx, { tenantId: p.tenantId, actorId: `apikey:${p.keyId}`, action: ex ? "api.product.update" : "api.product.create", entity: "Product", entityId: prod.id, payload: { sku: b.sku } });
    return { prod, created: !ex };
  });
  return json({ data: productOut(prod) }, created ? 201 : 200);
});

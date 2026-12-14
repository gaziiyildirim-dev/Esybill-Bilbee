import { z } from "zod";
import { receiveStockBySku } from "@/modules/stock/warehouse-service";
import { api, json } from "@/modules/api/handler";

export const runtime = "nodejs";
const Body = z.object({ sku: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(10_000_000), warehouseId: z.string().max(40).optional() }).strict();

/** Mal kabul (stok girişi). API anahtarları depo kapsamıyla sınırlanmaz (scope: null) — anahtarı yalnızca güvenilir sisteme verin. */
export const POST = api("stock:write", async (p, req) => {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: { code: "invalid_body", fields: parsed.error.issues.map((i) => i.path.join(".")) } }, 422);
  await receiveStockBySku({ tenantId: p.tenantId, actorId: `apikey:${p.keyId}`, sku: parsed.data.sku, quantity: parsed.data.quantity, warehouseId: parsed.data.warehouseId, scope: null });
  return json({ data: { ok: true } }, 201);
});

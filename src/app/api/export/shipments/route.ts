import { getContext } from "@/lib/auth";
import { can } from "@/modules/core/rbac";
import { tenantDb } from "@/modules/core/tenant-db";
import { shipmentsCsv } from "@/modules/shipping/csv-export";

export const runtime = "nodejs";

/** GET /api/export/shipments?id=<orderId>&id=<orderId> → CSV für Versandportale (DPD, GLS, Hermes …) */
export async function GET(req: Request) {
  const ctx = await getContext();
  if (!can(ctx, "shipping:write")) return new Response("Keine Berechtigung", { status: 403 });
  const ids = new URL(req.url).searchParams.getAll("id").slice(0, 500);
  if (!ids.length) return new Response("id fehlt", { status: 400 });
  const orders = await tenantDb(ctx.tenantId).order.findMany({ where: { id: { in: ids } }, include: { items: { include: { product: true } }, customer: true } });
  const rows = orders.map((o) => {
    const a = o.shippingAddress as { name?: string; line1?: string; line2?: string; postalCode?: string; city?: string; country?: string };
    return {
      orderNumber: o.orderNumber, name: a.name ?? o.customer?.name ?? "", company: o.customer?.company ?? undefined, line1: a.line1 ?? "", line2: a.line2,
      postalCode: a.postalCode ?? "", city: a.city ?? "", country: a.country ?? "", email: o.customer?.email ?? undefined,
      weightGrams: o.items.reduce((s, i) => s + (i.product?.weightGrams ?? 500) * i.quantity, 0),
    };
  });
  return new Response(shipmentsCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="versand.csv"', "cache-control": "private, no-store" } });
}

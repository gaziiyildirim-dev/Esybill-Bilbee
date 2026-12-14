import { getContext } from "@/lib/auth";
import { can } from "@/modules/core/rbac";
import { tenantDb } from "@/modules/core/tenant-db";
import { customersCsv } from "@/modules/orders/customers-csv";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await getContext();
  if (!can(ctx, "orders:read")) return new Response("Keine Berechtigung", { status: 403 });
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 80);
  const list = await tenantDb(ctx.tenantId).customer.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { company: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {},
    orderBy: { createdAt: "asc" }, take: 20000,
  });
  const rows = list.map((c) => {
    const a = c.billingAddress as { line1?: string; postalCode?: string; city?: string; country?: string };
    return { name: c.name, company: c.company ?? "", email: c.email ?? "", vatId: c.vatId ?? "", line1: a.line1 ?? "", postalCode: a.postalCode ?? "", city: a.city ?? "", country: a.country ?? "" };
  });
  return new Response(customersCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="kunden.csv"', "cache-control": "private, no-store" } });
}

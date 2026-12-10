import { tenantDb } from "@/modules/core/tenant-db";
import { api, json, pageOut, pageParams } from "@/modules/api/handler";
import { customerOut } from "@/modules/api/serialize";

export const runtime = "nodejs";

export const GET = api("orders:read", async (p, req) => {
  const url = new URL(req.url);
  const { limit, cursor } = pageParams(url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const rows = await tenantDb(p.tenantId).customer.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {},
    orderBy: { id: "asc" }, take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  return json(pageOut(rows.map(customerOut), limit));
});

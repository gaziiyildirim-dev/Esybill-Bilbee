import { tenantDb } from "@/modules/core/tenant-db";
import { api, json, pageOut, pageParams } from "@/modules/api/handler";
import { orderOut } from "@/modules/api/serialize";

export const runtime = "nodejs";
const STATUS = ["NEW", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"];

export const GET = api("orders:read", async (p, req) => {
  const url = new URL(req.url);
  const { limit, cursor } = pageParams(url);
  const status = url.searchParams.get("status");
  const since = url.searchParams.get("since") ? new Date(url.searchParams.get("since")!) : null;
  const rows = await tenantDb(p.tenantId).order.findMany({
    where: { ...(status && STATUS.includes(status) ? { status: status as never } : {}), ...(since && !Number.isNaN(since.getTime()) ? { placedAt: { gte: since } } : {}) },
    orderBy: [{ placedAt: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  return json(pageOut(rows.map(orderOut).map((o) => ({ ...o })), limit));
});

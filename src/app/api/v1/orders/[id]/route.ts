import { tenantDb } from "@/modules/core/tenant-db";
import { AppError } from "@/modules/core/errors";
import { api, json } from "@/modules/api/handler";
import { orderOut } from "@/modules/api/serialize";

export const runtime = "nodejs";

export const GET = api("orders:read", async (p, _req, ctx) => {
  const { id } = await ctx.params;
  const o = await tenantDb(p.tenantId).order.findFirst({ where: { id }, include: { items: true } });
  if (!o) throw new AppError("not_found");
  return json({ data: orderOut(o) });
});

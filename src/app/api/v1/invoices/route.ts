import { tenantDb } from "@/modules/core/tenant-db";
import { api, json, pageOut, pageParams } from "@/modules/api/handler";
import { invoiceOut } from "@/modules/api/serialize";

export const runtime = "nodejs";

export const GET = api("invoices:read", async (p, req) => {
  const url = new URL(req.url);
  const { limit, cursor } = pageParams(url);
  const kind = url.searchParams.get("kind");
  const rows = await tenantDb(p.tenantId).invoice.findMany({
    where: { status: "ISSUED", ...(kind && ["INVOICE", "CREDIT_NOTE"].includes(kind) ? { kind: kind as never } : {}) }, // taslaklar dışarı çıkmaz
    orderBy: [{ issueDate: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  return json(pageOut(rows.map(invoiceOut), limit));
});

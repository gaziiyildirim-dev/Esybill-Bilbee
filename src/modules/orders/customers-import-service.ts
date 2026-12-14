import type { Prisma } from "@prisma/client";
import { prismaBase } from "@/modules/core/tenant-db";
import { tenantDb } from "@/modules/core/tenant-db";
import { appendAudit } from "@/modules/core/audit-service";
import { parseCustomersCsv } from "./customers-import";

/** E-Mail ile mevcut müşteri varsa atlanır (çift kayıt yok). Dosya içi tekrarlar da atlanır. */
export async function importCustomers(a: { tenantId: string; actorId: string; text: string }) {
  const { rows, skipped } = parseCustomersCsv(a.text);
  const db = tenantDb(a.tenantId);
  const emails = [...new Set(rows.map((r) => r.email).filter((e): e is string => !!e))];
  const existing = new Set((await db.customer.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: { email: true } })).map((c) => c.email!.toLowerCase()));
  let created = 0, duplicates = 0;
  const data: Prisma.CustomerCreateManyInput[] = [];
  for (const r of rows) {
    if (r.email && existing.has(r.email)) { duplicates++; continue; }
    if (r.email) existing.add(r.email);
    data.push({ tenantId: a.tenantId, name: r.name, company: r.company ?? null, email: r.email ?? null, vatId: r.vatId ?? null, billingAddress: { line1: r.line1, city: r.city, postalCode: r.postalCode, country: r.country } });
  }
  await prismaBase.$transaction(async (tx) => {
    if (data.length) await tx.customer.createMany({ data });
    created = data.length;
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "customer.import", entity: "Customer", entityId: "bulk", payload: { created, duplicates, skipped } });
  });
  return { created, duplicates, skipped };
}

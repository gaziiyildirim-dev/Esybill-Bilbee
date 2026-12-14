import type { Prisma } from "@prisma/client";
import { GENESIS_HASH, computeHash } from "./audit";

/**
 * Hash zincirine ekleme. Tenant başına advisory lock ile sıralanır; zincir transaction'ın ömrü boyunca tutarlı kalır.
 * Çağıran, iş kaydıyla AYNI transaction'ı (tx) geçmelidir: kayıt ve log birlikte commit olur ya da birlikte geri alınır.
 */
export async function appendAudit(
  tx: Prisma.TransactionClient,
  a: { tenantId: string; actorId?: string | null; action: string; entity: string; entityId: string; payload: Prisma.InputJsonValue },
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"audit:" + a.tenantId}))`;
  const last = await tx.auditLog.findFirst({ where: { tenantId: a.tenantId }, orderBy: { id: "desc" }, select: { hash: true } });
  const prevHash = last?.hash ?? GENESIS_HASH;
  return tx.auditLog.create({
    data: {
      tenantId: a.tenantId, actorId: a.actorId ?? null, action: a.action, entity: a.entity, entityId: a.entityId,
      payload: a.payload, prevHash, hash: computeHash(prevHash, a.payload),
    },
  });
}

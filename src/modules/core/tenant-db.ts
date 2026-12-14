import { Prisma, PrismaClient } from "@prisma/client";

/** Doğrudan tenantId taşıyan modeller. Bunlara tenantId'siz erişim engellenir. */
const TENANT_MODELS = new Set<string>([
  "Membership", "Invitation", "Channel", "Warehouse", "Product", "StockLevel", "StockMovement",
  "Customer", "Order", "CarrierAccount", "Shipment", "NumberSeries", "Invoice", "LedgerEntry",
  "AuditLog", "InboundDocument", "Settlement", "AutomationRule", "EmailLog", "BusinessDocument", "DocNumberSeries", "Return", "Payment", "Dunning", "BundleComponent", "AgentAction", "AgentPolicy", "AgentPolicyRun", "AgentMemory", "Incident", "Supplier", "SupplierProduct", "PurchaseOrder", "PurchaseItem", "CustomRole", "RecurringInvoice", "ApiKey", "WebhookEndpoint", "WebhookDelivery", "PriceGroup", "PriceTier", "StockCount", "StockCountLine", "CustomStatus", "FxRate", "SsoConfig", "SsoIdentity",
]);

const READ_OPS = new Set(["findMany", "findFirst", "findFirstOrThrow", "count", "aggregate", "groupBy", "updateMany", "deleteMany"]);

export const prismaBase = new PrismaClient();

/**
 * Tenant kapsamlı istemci (CLAUDE.md kural 2).
 * - Okuma/toplu işlemlerde where'e tenantId eklenir.
 * - create'te data.tenantId zorlanır; farklı tenantId verilirse hata.
 * - findUnique/update/delete(tek kayıt) kapalı: findFirst + tenantId kullanılmalı.
 */
export function tenantDb(tenantId: string) {
  if (!tenantId) throw new Error("tenantId zorunlu");
  return prismaBase.$extends({
    name: "tenant-scope",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          const a = args as Record<string, any>;

          if (READ_OPS.has(operation)) {
            a.where = { ...(a.where ?? {}), tenantId };
            return query(a);
          }
          if (operation === "create") {
            if (a.data?.tenantId && a.data.tenantId !== tenantId) throw new Error("Tenant uyuşmazlığı");
            a.data = { ...a.data, tenantId };
            return query(a);
          }
          if (operation === "createMany") {
            const rows = Array.isArray(a.data) ? a.data : [a.data];
            a.data = rows.map((r: any) => {
              if (r.tenantId && r.tenantId !== tenantId) throw new Error("Tenant uyuşmazlığı");
              return { ...r, tenantId };
            });
            return query(a);
          }
          throw new Error(
            `${model}.${operation} tenant istemcisinde yasak; findFirst({where:{id}}) + updateMany/create kullanın`,
          );
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof tenantDb>;
export type { Prisma };

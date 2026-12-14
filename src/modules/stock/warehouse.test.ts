import { describe, expect, it, vi } from "vitest";

const moves: any[] = [];
const levels: Record<string, { id: string; onHand: number; reserved: number }> = { w1: { id: "l1", onHand: 10, reserved: 4 }, w2: { id: "l2", onHand: 0, reserved: 0 } };
const tx = {
  stockLevel: {
    upsert: async () => ({}),
    findFirstOrThrow: async ({ where }: any) => levels[where.warehouseId],
    update: async ({ where, data }: any) => {
      const l = where.id ? Object.values(levels).find((x) => x.id === where.id)! : levels[where.productId_warehouseId.warehouseId]!;
      l.onHand += data.onHand.increment ?? -data.onHand.decrement;
    },
  },
  stockMovement: { create: async (x: any) => { moves.push(x.data); } },
  $queryRaw: async () => [],
};
vi.mock("../core/tenant-db", () => ({ prismaBase: {
  product: { findFirst: async ({ where }: any) => (where.sku === "A" ? { id: "p" } : null) },
  warehouse: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({ id })) },
  $transaction: async (f: any) => f(tx),
} }));
vi.mock("../core/audit-service", () => ({ appendAudit: async () => {} }));
import { transferStock } from "./warehouse-service";

const base = { tenantId: "t", actorId: "u", sku: "A", fromId: "w1", toId: "w2", scope: null };
describe("Umlagerung", () => {
  it("bewegt nur freien Bestand und bucht zwei Bewegungen", async () => {
    await transferStock({ ...base, quantity: 6 });
    expect(levels.w1!.onHand).toBe(4);
    expect(levels.w2!.onHand).toBe(6);
    expect(moves.map((m) => m.quantity)).toEqual([-6, 6]);
  });
  it("reservierte Ware, gleiches Lager, falsche Menge, unbekannte SKU", async () => {
    await expect(transferStock({ ...base, quantity: 1 })).rejects.toMatchObject({ code: "transfer_insufficient", params: { available: 0 } });
    await expect(transferStock({ ...base, toId: "w1", quantity: 1 })).rejects.toMatchObject({ code: "transfer_same" });
    await expect(transferStock({ ...base, quantity: 0 })).rejects.toMatchObject({ code: "qty_invalid" });
    await expect(transferStock({ ...base, sku: "Z", quantity: 1 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("depo kapsamı", () => {
  it("kaynak veya hedef kapsam dışındaysa reddedilir; ikisi de içindeyse çalışır", async () => {
    await expect(transferStock({ ...base, scope: ["w1"], quantity: 1 })).rejects.toMatchObject({ code: "warehouse_scope" }); // hedef w2 dışarıda
    await expect(transferStock({ ...base, scope: ["w2"], quantity: 1 })).rejects.toMatchObject({ code: "warehouse_scope" }); // kaynak w1 dışarıda
    // kapsam geçildi → ilk engel artık serbest stok (önceki test serbest stoğu tüketti)
    await expect(transferStock({ ...base, scope: ["w1", "w2"], quantity: 1 })).rejects.toMatchObject({ code: "transfer_insufficient" });
  });
});

import { describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const products: Record<string, any> = {
  A: { id: "a", sku: "A", parentId: null, variants: [], bundleParts: [] },
  B: { id: "b", sku: "B", parentId: null, variants: [], bundleParts: [] },
  V: { id: "v", sku: "V", parentId: "b", variants: [], bundleParts: [] },
  P: { id: "p", sku: "P", parentId: null, variants: [{ id: "x" }], bundleParts: [] },
};
vi.mock("../core/tenant-db", () => ({ prismaBase: {
  product: { findFirst: async ({ where }: any) => products[where.sku] ?? null, updateMany: async () => { calls.push("update"); } },
  $transaction: async (f: any) => f({ product: { updateMany: async () => { calls.push("update"); } } }),
} }));
vi.mock("../core/audit-service", () => ({ appendAudit: async () => { calls.push("audit"); } }));
import { setVariant } from "./variant-service";

const base = { tenantId: "t", actorId: "u" };
describe("varyant kuralları", () => {
  it("geçerli bağlama yazar ve denetim kaydı bırakır", async () => {
    await setVariant({ ...base, variantSku: "A", parentSku: "B", label: " Rot / L " });
    expect(calls).toEqual(["update", "audit"]);
  });
  it("kendisi, boş etiket, iç içe, olmayan ürün reddedilir", async () => {
    await expect(setVariant({ ...base, variantSku: "A", parentSku: "A", label: "x" })).rejects.toMatchObject({ code: "variant_self" });
    await expect(setVariant({ ...base, variantSku: "A", parentSku: "B", label: " " })).rejects.toMatchObject({ code: "variant_label" });
    await expect(setVariant({ ...base, variantSku: "A", parentSku: "V", label: "x" })).rejects.toMatchObject({ code: "variant_nested" });
    await expect(setVariant({ ...base, variantSku: "P", parentSku: "B", label: "x" })).rejects.toMatchObject({ code: "variant_nested" });
    await expect(setVariant({ ...base, variantSku: "Q", parentSku: "B", label: "x" })).rejects.toMatchObject({ code: "not_found" });
  });
});

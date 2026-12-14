import { describe, expect, it } from "vitest";
import { picksForCredit, planReturn } from "./plan";

const items = [{ id: "i1", sku: "A", quantity: 3 }, { id: "i2", sku: "B", quantity: 1 }];
describe("iade planı", () => {
  it("kısmi iade: sipariş tamamen iade edilmiş sayılmaz", () => {
    const r = planReturn(items, new Map(), [{ orderItemId: "i1", quantity: 1 }]);
    expect(r.fullyReturned).toBe(false);
    expect(r.items).toEqual([{ orderItemId: "i1", sku: "A", quantity: 1 }]);
  });
  it("kümülatif iade tamamlanınca RETURNED", () => {
    const r = planReturn(items, new Map([["i1", 2]]), [{ orderItemId: "i1", quantity: 1 }, { orderItemId: "i2", quantity: 1 }]);
    expect(r.fullyReturned).toBe(true);
  });
  it("fazla/geçersiz/boş reddedilir", () => {
    expect(() => planReturn(items, new Map([["i1", 3]]), [{ orderItemId: "i1", quantity: 1 }])).toThrow(/return_exceeds/);
    expect(() => planReturn(items, new Map(), [{ orderItemId: "x", quantity: 1 }])).toThrow(/return_invalid/);
    expect(() => planReturn(items, new Map(), [{ orderItemId: "i1", quantity: 0 }])).toThrow(/return_empty/);
  });
  it("fatura satırlarıyla SKU eşlemesi", () => {
    const lines = [{ position: 1, sku: "A", quantity: 2 }, { position: 2, sku: "A", quantity: 1 }, { position: 3, sku: null, quantity: 1 }];
    expect(picksForCredit(lines, [{ sku: "A", quantity: 3 }])).toEqual([{ position: 1, quantity: 2 }, { position: 2, quantity: 1 }]);
    expect(() => picksForCredit(lines, [{ sku: "Z", quantity: 1 }])).toThrow(/return_no_invoice_line/);
  });
});

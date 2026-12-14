import { describe, expect, it } from "vitest";
import { buildPickList } from "./picklist";
import { customersCsv } from "./customers-csv";

describe("toplama listesi", () => {
  it("SKU toplamları, sipariş listesi, sıralama (sayısal), SKU'suz sonda", () => {
    const r = buildPickList([
      { orderNumber: "A", items: [{ sku: "SKU-10", name: "On", quantity: 1 }, { sku: "SKU-2", name: "Iki", quantity: 2 }, { sku: "", name: "Hizmet", quantity: 1 }] },
      { orderNumber: "B", items: [{ sku: "SKU-2", name: "Iki (alt ad)", quantity: 3 }] },
    ]);
    expect(r.totalQuantity).toBe(7);
    expect(r.lines.map((l) => l.sku)).toEqual(["SKU-2", "SKU-10", ""]);
    expect(r.lines[0]).toMatchObject({ quantity: 5, orders: ["A", "B"] });
  });
});
describe("müşteri CSV", () => {
  it("enjeksiyon kaçışı", () => {
    const c = customersCsv([{ name: "@evil", company: "", email: "a@b.de", vatId: "", line1: "x;y", postalCode: "1", city: "c", country: "DE" }]);
    expect(c).toContain("'@evil");
    expect(c).toContain('"x;y"');
  });
});

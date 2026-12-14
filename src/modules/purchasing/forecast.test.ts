import { describe, expect, it } from "vitest";
import { suggestReorder } from "./forecast";

const base = { windowDays: 30, leadTimeDays: 7, minStock: 0 };
describe("yeniden sipariş önerisi", () => {
  it("satış yoksa ve min. stok yoksa öneri yok", () => expect(suggestReorder({ ...base, sold: 0, available: 0, incoming: 0 }).qty).toBe(0));
  it("yeterli stokta öneri yok", () => expect(suggestReorder({ ...base, sold: 30, available: 100, incoming: 0 }).urgency).toBe("ok")); // 1/gün, ROP=14
  it("sipariş noktası altında: hedef = ROP + 14 gün satış − pozisyon", () => {
    const f = suggestReorder({ ...base, sold: 30, available: 10, incoming: 0 }); // rate 1, ROP 14, target 28
    expect(f).toMatchObject({ dailyRate: 1, reorderPoint: 14, qty: 18 });
  });
  it("yoldaki sipariş pozisyona sayılır", () => expect(suggestReorder({ ...base, sold: 30, available: 10, incoming: 18 }).qty).toBe(0));
  it("asgari sipariş miktarına yukarı yuvarlar", () => expect(suggestReorder({ ...base, sold: 30, available: 10, incoming: 0, minOrderQty: 25 }).qty).toBe(25));
  it("min. stok satış olmasa da dikkate alınır", () => expect(suggestReorder({ ...base, sold: 0, available: 2, incoming: 0, minStock: 10 })).toMatchObject({ qty: 8, urgency: "soon" }));
  it("stok sıfır ve satış varsa kritik; teslim süresinden az gün kaldıysa kritik", () => {
    expect(suggestReorder({ ...base, sold: 30, available: 0, incoming: 0 }).urgency).toBe("critical");
    expect(suggestReorder({ ...base, sold: 60, available: 10, incoming: 0 }).urgency).toBe("critical"); // 5 gün < 7
    expect(suggestReorder({ ...base, sold: 30, available: 12, incoming: 0 }).urgency).toBe("soon"); // 12 gün ≥ 7
  });
  it("negatif/yanlış girdi çökertmez", () => expect(suggestReorder({ ...base, sold: -5, windowDays: 0, available: 0, incoming: 0 }).dailyRate).toBe(0));
});

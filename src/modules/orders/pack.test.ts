import { describe, expect, it } from "vitest";
import { applyScan, isComplete, type PackItem } from "./pack";

const items: PackItem[] = [{ sku: "A-1", ean: "4006381333931", name: "Tasse", quantity: 2 }, { sku: "B-2", ean: null, name: "Becher", quantity: 1 }];
describe("paket istasyonu", () => {
  it("EAN ve SKU (büyük/küçük harf) ile eşler", () => {
    expect(applyScan(items, [0, 0], "4006381333931")).toEqual({ kind: "ok", index: 0 });
    expect(applyScan(items, [0, 0], " b-2 ")).toEqual({ kind: "ok", index: 1 });
  });
  it("fazla tarama ve bilinmeyen kod", () => {
    expect(applyScan(items, [2, 0], "A-1")).toEqual({ kind: "complete_line", index: 0 });
    expect(applyScan(items, [0, 0], "XYZ")).toEqual({ kind: "unknown" });
    expect(applyScan(items, [0, 0], "  ")).toEqual({ kind: "unknown" });
  });
  it("aynı SKU iki satırda: eksik olan ilk satır dolar", () => {
    const dup: PackItem[] = [{ sku: "S", name: "a", quantity: 1 }, { sku: "S", name: "b", quantity: 1 }];
    expect(applyScan(dup, [1, 0], "S")).toEqual({ kind: "ok", index: 1 });
  });
  it("tamamlanma", () => {
    expect(isComplete(items, [2, 1])).toBe(true);
    expect(isComplete(items, [2, 0])).toBe(false);
    expect(isComplete([], [])).toBe(false);
  });
});

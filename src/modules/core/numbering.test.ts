import { describe, expect, it, vi } from "vitest";

let current = 5;
const upd: unknown[] = [];
const tx = {
  numberSeries: { upsert: async () => ({}), updateMany: async (x: unknown) => { upd.push(x); } },
  docNumberSeries: { upsert: async () => ({}), updateMany: async (x: unknown) => { upd.push(x); } },
  $queryRaw: async () => [{ nextNumber: current }],
};
vi.mock("./tenant-db", () => ({ prismaBase: { $transaction: async (f: (t: unknown) => unknown) => f(tx) } }));
vi.mock("./audit-service", () => ({ appendAudit: async (_t: unknown, a: unknown) => { upd.push(a); } }));
import { saveSeries, validPrefix } from "./numbering";
import { isHexColor, logoType, validateLogo } from "../documents/layout";

const base = { tenantId: "t", actorId: "u", year: 2026 };
describe("Nummernkreise", () => {
  it("Präfix-Validierung", () => {
    expect(validPrefix("RE-")).toBe(true);
    expect(validPrefix("")).toBe(true);
    expect(validPrefix("A B")).toBe(false);
    expect(validPrefix("x".repeat(13))).toBe(false);
  });
  it("Zähler darf steigen, nicht sinken", async () => {
    await saveSeries({ ...base, key: "INVOICE", prefix: "R-", nextNumber: 1000 });
    expect(upd.length).toBe(2);
    await expect(saveSeries({ ...base, key: "INVOICE", prefix: "R-", nextNumber: 4 })).rejects.toMatchObject({ code: "series_lower", params: { min: 5 } });
    await expect(saveSeries({ ...base, key: "QUOTE", prefix: "bad prefix", nextNumber: 9 })).rejects.toMatchObject({ code: "series_prefix" });
    await expect(saveSeries({ ...base, key: "QUOTE", prefix: "A", nextNumber: 1.5 })).rejects.toMatchObject({ code: "series_number" });
  });
});
describe("PDF-Layout", () => {
  it("Farbe und Logo-Prüfung", () => {
    expect(isHexColor("#a1B2c3")).toBe(true);
    expect(isHexColor("red")).toBe(false);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]);
    expect(logoType(png)).toBe("png");
    expect(() => validateLogo(png)).not.toThrow();
    expect(() => validateLogo(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow();
    expect(() => validateLogo(new Uint8Array(300 * 1024).fill(0xff))).toThrow();
  });
});

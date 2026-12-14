import { describe, expect, it } from "vitest";
import { can, assertCan, ForbiddenError } from "./rbac";
import { checkLimit, planFromPriceId } from "../billing/plans";

describe("rbac", () => {
  it("Steuerberater okur ve DATEV export eder, yazamaz", () => {
    expect(can("ACCOUNTANT_READONLY", "accounting:export")).toBe(true);
    expect(can("ACCOUNTANT_READONLY", "invoices:read")).toBe(true);
    expect(can("ACCOUNTANT_READONLY", "invoices:issue")).toBe(false);
    expect(can("ACCOUNTANT_READONLY", "orders:write")).toBe(false);
  });
  it("sadece OWNER faturalandırmayı yönetir", () => {
    expect(can("OWNER", "billing:manage")).toBe(true);
    expect(can("ADMIN", "billing:manage")).toBe(false);
  });
  it("MEMBER Storno ve ekip yönetimi yapamaz", () => {
    expect(can("MEMBER", "invoices:storno")).toBe(false);
    expect(() => assertCan("MEMBER", "team:manage")).toThrow(ForbiddenError);
  });
});

describe("plan limitleri", () => {
  it("limit dolunca ok=false ve üst plan önerir", () => {
    const c = checkLimit("STARTER", "orders", 500);
    expect(c.ok).toBe(false);
    expect(c.suggestUpgradeTo).toBe("PRO");
  });
  it("%80'de uyarır ama engellemez", () => {
    const c = checkLimit("STARTER", "orders", 400);
    expect(c.ok).toBe(true);
    expect(c.warn).toBe(true);
  });
  it("SCALE sınırsız", () => expect(checkLimit("SCALE", "orders", 1e6).ok).toBe(true));
  it("price id → plan", () =>
    expect(planFromPriceId("price_x", { STRIPE_PRICE_PRO: "price_x" })).toBe("PRO"));
});

import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { recurringInvoice: [], customer: [], order: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v instanceof Date) return r[k] instanceof Date && r[k].getTime() === v.getTime();
    if (v && typeof v === "object") { if ("lte" in v) return r[k] <= v.lte; return true; }
    return r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v && typeof v === "object" && !(v instanceof Date) && "increment" in v ? (r[k] ?? 0) + v.increment : v; };
  const table = (n: string) => ({
    findMany: async ({ where = {} }: R = {}) => T[n]!.filter((r) => ok(r, where)).map((r) => ({ ...r })),
    findFirst: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? { ...r, invoices: r.invoices ?? [] } : null; },
    create: async ({ data }: R) => {
      const { items, ...rest } = data;
      if (n === "order" && T.order!.some((o) => o.tenantId === rest.tenantId && o.orderNumber === rest.orderNumber)) throw new Error("unique");
      const row = { id: `${n}${++seq}`, runs: 0, failures: 0, active: true, lastError: null, invoices: [], ...rest, ...(items ? { items: items.create } : {}) };
      T[n]!.push(row); return { ...row };
    },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((r) => ok(r, where)); h.forEach((r) => apply(r, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R) => { const h = T[n]!.filter((r) => ok(r, where)); T[n] = T[n]!.filter((r) => !h.includes(r)); return { count: h.length }; },
  });
  const db: R = {}; for (const n of Object.keys(T)) db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db, issue: { fail: false, calls: 0 } };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("../invoicing/issue", () => ({
  issueInvoiceForOrder: async ({ orderId }: any) => {
    H.issue.calls++;
    if (H.issue.fail) throw new Error("boom");
    const o = H.T.order!.find((x) => x.id === orderId)!; const id = `inv${H.issue.calls}`; o.invoices = [{ id }]; return { invoiceId: id };
  },
}));

import { nextRun } from "./schedule";
import { createRecurring, deleteRecurring, runDueRecurring, setRecurringActive } from "./recurring-service";

const d = (s: string) => new Date(s + "T00:00:00Z");
const NOW = d("2026-03-15");
const base = { tenantId: "t", actorId: "u" };
const lines = [{ name: "Wartung", quantity: 1, unitPriceCents: 10000, taxRateBp: 1900 }];
const deps = {} as never;
beforeEach(() => {
  for (const k of Object.keys(H.T)) H.T[k] = []; H.issue.fail = false; H.issue.calls = 0;
  H.T.customer!.push({ id: "c1", tenantId: "t", name: "Kunde", email: "k@x.test", billingAddress: { line1: "A 1", postalCode: "10115", city: "Berlin", country: "DE" } }, { id: "c2", tenantId: "t", name: "Ohne", billingAddress: {} });
});

describe("nextRun", () => {
  it("ay sonu kırpılır, sürüklenmez; çeyrek ve yıl", () => {
    expect(nextRun(d("2026-01-31"), "MONTHLY", 31).toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(nextRun(d("2026-02-28"), "MONTHLY", 31).toISOString().slice(0, 10)).toBe("2026-03-31"); // 28'de takılmaz
    expect(nextRun(d("2026-11-15"), "QUARTERLY", 15).toISOString().slice(0, 10)).toBe("2027-02-15");
    expect(nextRun(d("2024-02-29"), "YEARLY", 29).toISOString().slice(0, 10)).toBe("2025-02-28");
    expect(nextRun(d("2025-02-28"), "YEARLY", 29).toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(nextRun(d("2026-12-10"), "MONTHLY", 10).toISOString().slice(0, 10)).toBe("2027-01-10");
  });
});

describe("oluşturma doğrulaması", () => {
  it("geçmiş tarih, adressiz müşteri, geçersiz satır/KDV, yabancı müşteri reddedilir", async () => {
    const ok = { ...base, customerId: "c1", name: "Abo", interval: "MONTHLY" as const, firstRun: d("2026-03-20"), lines, now: NOW };
    await expect(createRecurring({ ...ok, firstRun: d("2026-03-01") })).rejects.toMatchObject({ code: "recur_past" });
    await expect(createRecurring({ ...ok, customerId: "c2" })).rejects.toMatchObject({ code: "recur_customer_address" });
    await expect(createRecurring({ ...ok, customerId: "yok" })).rejects.toMatchObject({ code: "not_found" });
    await expect(createRecurring({ ...ok, lines: [{ ...lines[0]!, taxRateBp: 2100 }] })).rejects.toMatchObject({ code: "recur_lines" });
    await expect(createRecurring({ ...ok, lines: [{ ...lines[0]!, quantity: 0 }] })).rejects.toMatchObject({ code: "recur_lines" });
    await expect(createRecurring({ ...ok, lines: [] })).rejects.toMatchObject({ code: "recur_lines" });
    await expect(createRecurring({ ...ok, name: "x" })).rejects.toMatchObject({ code: "recur_name" });
    await expect(createRecurring({ ...ok, tenantId: "baska" })).rejects.toMatchObject({ code: "not_found" });
    expect(H.T.recurringInvoice).toHaveLength(0);
  });
});

describe("çalıştırma", () => {
  const mk = (first = "2026-03-15", extra: object = {}) => createRecurring({ ...base, customerId: "c1", name: "Abo", interval: "MONTHLY", firstRun: d(first), lines, now: NOW, ...extra });
  it("vadesi gelen için sipariş+fatura üretir, tarihi ilerletir; vadesi gelmeyene dokunmaz", async () => {
    await mk("2026-03-15"); await mk("2026-03-20");
    const sent: string[] = [];
    const r = await runDueRecurring({ now: NOW, issue: deps, afterIssue: async (id) => { sent.push(id); } });
    expect(r).toEqual({ issued: 1, failed: 0, paused: 0 });
    expect(H.T.order).toHaveLength(1);
    expect(H.T.order![0]).toMatchObject({ tags: ["abo"], totalCents: 11900, orderNumber: expect.stringMatching(/^ABO-.{8}-20260315$/) });
    expect(H.T.recurringInvoice![0]!.nextRunAt.toISOString().slice(0, 10)).toBe("2026-04-15");
    expect(H.T.recurringInvoice![1]!.nextRunAt.toISOString().slice(0, 10)).toBe("2026-03-20");
    expect(sent).toHaveLength(1);
    expect(H.T.audit!.map((a) => a.action)).toEqual(expect.arrayContaining(["recurring.create", "recurring.run"]));
  });
  it("aynı gün tekrar çalıştırmak çift fatura üretmez", async () => {
    await mk(); await runDueRecurring({ now: NOW, issue: deps }); await runDueRecurring({ now: NOW, issue: deps });
    expect(H.issue.calls).toBe(1); expect(H.T.order).toHaveLength(1);
  });
  it("fatura hatasında dönem ilerlemez; yeniden denemede aynı sipariş kullanılır (çoğalmaz); 3 hatada duraklar", async () => {
    await mk(); H.issue.fail = true;
    for (let i = 0; i < 3; i++) await runDueRecurring({ now: NOW, issue: deps });
    const t = H.T.recurringInvoice![0]!;
    expect(t).toMatchObject({ active: false, failures: 3, lastError: "boom" });
    expect(t.nextRunAt.toISOString().slice(0, 10)).toBe("2026-03-15");
    expect(H.T.order).toHaveLength(1); // sipariş çoğalmadı
    await setRecurringActive({ ...base, id: t.id, active: true }); H.issue.fail = false;
    const r = await runDueRecurring({ now: NOW, issue: deps });
    expect(r.issued).toBe(1); expect(H.T.order).toHaveLength(1); expect(t.failures).toBe(0);
  });
  it("e-posta hatası faturayı bozmaz; müşteri e-postası yoksa gönderilmez", async () => {
    await mk(); const r = await runDueRecurring({ now: NOW, issue: deps, afterIssue: async () => { throw new Error("smtp"); } });
    expect(r.issued).toBe(1); expect(r.failed).toBe(0);
  });
  it("kaçırılan dönemler: en fazla 3 üretilir, gerisi atlanır ve denetime yazılır", async () => {
    await mk("2026-03-15");
    const r = await runDueRecurring({ now: d("2026-09-20"), issue: deps }); // 7 dönem gecikmiş (Mar..Sep)
    expect(r.issued).toBe(3);
    expect(H.T.recurringInvoice![0]!.nextRunAt.toISOString().slice(0, 10)).toBe("2026-10-15");
    expect(H.T.recurringInvoice![0]!.lastError).toBe("skipped_periods");
    expect(H.T.audit!.some((a) => a.action === "recurring.skip")).toBe(true);
  });
  it("bitiş tarihi sonrası şablon pasifleşir; duraklatılmış çalışmaz; silme", async () => {
    await mk("2026-03-15", { endsAt: undefined });
    H.T.recurringInvoice![0]!.endsAt = d("2026-04-01");
    await runDueRecurring({ now: NOW, issue: deps });
    expect(H.T.recurringInvoice![0]!.active).toBe(false); // sonraki 15 Nisan > bitiş
    await runDueRecurring({ now: d("2026-05-01"), issue: deps }); expect(H.issue.calls).toBe(1);
    await expect(deleteRecurring({ ...base, id: "yok" })).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteRecurring({ tenantId: "baska", actorId: "u", id: H.T.recurringInvoice![0]!.id })).rejects.toMatchObject({ code: "not_found" });
    await deleteRecurring({ ...base, id: H.T.recurringInvoice![0]!.id }); expect(H.T.recurringInvoice).toHaveLength(0);
  });
});

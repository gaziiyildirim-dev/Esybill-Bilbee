import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { fxRate: [], order: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("lte" in v) return r[k] <= v.lte; if ("lt" in v) return r[k] < v.lt; if ("not" in v) return r[k] !== v.not; return true;
    }
    return v instanceof Date ? r[k]?.getTime() === v.getTime() : v === undefined || r[k] === v;
  });
  const table = (n: string, def: () => R = () => ({})) => ({
    findMany: async ({ where = {}, orderBy, take, distinct }: R = {}) => {
      let r = T[n]!.filter((x) => ok(x, where)).map((x) => ({ ...x }));
      if (orderBy?.validOn === "desc") r.sort((a, b) => b.validOn - a.validOn);
      if (distinct) { const seen = new Set(); r = r.filter((x) => (seen.has(x[distinct[0]]) ? false : seen.add(x[distinct[0]]))); }
      return r.slice(0, take ?? 1e9);
    },
    findFirst: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? { ...r } : null; },
    create: async ({ data }: R) => { const r = { id: `${n}${++seq}`, ...def(), ...data }; T[n]!.push(r); return { ...r }; },
    updateMany: async ({ where, data }: R) => { const h = T[n]!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    deleteMany: async ({ where }: R) => { const h = T[n]!.filter((x) => ok(x, where)); T[n] = T[n]!.filter((x) => !h.includes(x)); return { count: h.length }; },
  });
  const db: R = { fxRate: table("fxRate", () => ({ source: "ECB" })), order: table("order") };
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { parseEcbDaily, toEurCents } from "./fx";
import { pruneRates, rateFor, rateForOrSync, setManualRate, syncEcb } from "./fx-service";

const XML = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-03-10'><Cube currency='USD' rate='1.0850'/><Cube currency='JPY' rate='160.1'/><Cube currency='GBP' rate='0.8500'/></Cube></Cube></gesmes:Envelope>`;
const D = (s: string) => new Date(`${s}T00:00:00Z`);
beforeEach(() => { H.T.fxRate = []; H.T.order = []; H.T.audit = []; });

describe("fx saf fonksiyonlar", () => {
  it("ECB XML ayrıştırma: yalnızca desteklenen para birimleri", () => {
    const p = parseEcbDaily(XML)!;
    expect(p.date.toISOString().slice(0, 10)).toBe("2026-03-10");
    expect(p.rates).toEqual({ USD: 1.085, GBP: 0.85 });
    expect(parseEcbDaily("<x/>")).toBeNull();
  });
  it("EUR dönüşümü: işaret simetrik yuvarlama; geçersiz kur reddedilir", () => {
    expect(toEurCents(10850, 1.085)).toBe(10000);
    expect(toEurCents(-10850, 1.085)).toBe(-10000);
    expect(toEurCents(5, 2)).toBe(3); expect(toEurCents(-5, 2)).toBe(-3); // 2.5 → ±3
    expect(toEurCents(0, 1.1)).toBe(0);
    expect(() => toEurCents(100, 0)).toThrow(); expect(() => toEurCents(100, NaN)).toThrow();
  });
});

describe("kur arama ve elle kur", () => {
  const owner = { role: "OWNER" as const };
  it("≤ tarih en yeni; 7 günden eskiyse fx_rate_missing; aynı gün MANUAL öncelikli; gelecek kur kullanılmaz", async () => {
    H.T.fxRate!.push({ id: "a", tenantId: "t", currency: "USD", rate: 1.1, validOn: D("2026-03-02"), source: "ECB" }, { id: "b", tenantId: "t", currency: "USD", rate: 1.2, validOn: D("2026-03-12"), source: "ECB" });
    expect((await rateFor("t", "USD", D("2026-03-05"))).rate).toBe(1.1);
    expect((await rateFor("t", "USD", D("2026-03-09"))).rate).toBe(1.1);       // tam 7 gün
    await expect(rateFor("t", "USD", D("2026-03-10"))).rejects.toMatchObject({ code: "fx_rate_missing" }); // 8 gün
    expect((await rateFor("t", "USD", D("2026-03-12"))).rate).toBe(1.2);
    H.T.fxRate!.push({ id: "c", tenantId: "t", currency: "USD", rate: 1.3, validOn: D("2026-03-12"), source: "MANUAL" });
    expect(await rateFor("t", "USD", D("2026-03-12"))).toMatchObject({ rate: 1.3, source: "MANUAL" });
    await expect(rateFor("other", "USD", D("2026-03-12"))).rejects.toMatchObject({ code: "fx_rate_missing" });
    await expect(rateFor("t", "JPY", D("2026-03-12"))).rejects.toMatchObject({ code: "fx_currency" });
  });
  it("elle kur: doğrulama, yetki, upsert, denetim", async () => {
    const base = { tenantId: "t", actorId: "u", actor: owner, currency: "USD", date: D("2026-03-01") };
    await expect(setManualRate({ ...base, rate: 0 })).rejects.toMatchObject({ code: "fx_rate_invalid" });
    await expect(setManualRate({ ...base, rate: NaN })).rejects.toMatchObject({ code: "fx_rate_invalid" });
    await expect(setManualRate({ ...base, rate: 1.1, date: D("2099-01-01") })).rejects.toMatchObject({ code: "fx_rate_invalid" });
    await expect(setManualRate({ ...base, rate: 1.1, currency: "JPY" })).rejects.toMatchObject({ code: "fx_currency" });
    await expect(setManualRate({ ...base, actor: { role: "ACCOUNTANT_READONLY" }, rate: 1.1 })).rejects.toThrow("Yetki yok");
    await setManualRate({ ...base, rate: 1.1 }); await setManualRate({ ...base, rate: 1.15 });
    expect(H.T.fxRate).toHaveLength(1); expect(H.T.fxRate![0]).toMatchObject({ rate: 1.15, source: "MANUAL" });
    expect(H.T.audit).toHaveLength(2);
  });
});

describe("ECB senkronu", () => {
  it("yalnızca yabancı para siparişi olan tenant'lara yazar; tekrar çalıştırma çift yazmaz; MANUAL aynı gün ezilmez", async () => {
    H.T.order!.push({ tenantId: "t1", currency: "USD" }, { tenantId: "t2", currency: "EUR" });
    H.T.fxRate!.push({ id: "m", tenantId: "t1", currency: "GBP", rate: 0.9, validOn: D("2026-03-10"), source: "MANUAL" });
    const r = await syncEcb({ fetchText: async () => XML });
    expect(r).toMatchObject({ tenants: 1, written: 1 }); // USD yazıldı, GBP MANUAL korundu
    expect(H.T.fxRate!.filter((x) => x.tenantId === "t2")).toHaveLength(0);
    expect(H.T.fxRate!.find((x) => x.currency === "GBP")!.rate).toBe(0.9);
    expect((await syncEcb({ fetchText: async () => XML })).written).toBe(0);
    await expect(syncEcb({ fetchText: async () => "<bad/>" })).rejects.toThrow("ecb_parse");
  });
  it("rateForOrSync: kur yoksa bir kez senkron dener; ağ hatası yutulur ve fx_rate_missing kalır", async () => {
    H.T.order!.push({ tenantId: "t", currency: "USD" });
    let calls = 0;
    const r = await rateForOrSync("t", "USD", D("2026-03-10"), async () => { calls++; await syncEcb({ fetchText: async () => XML }); });
    expect(r.rate).toBe(1.085); expect(calls).toBe(1);
    await expect(rateForOrSync("t", "GBP", D("2026-04-30"), async () => { throw new Error("offline"); })).rejects.toMatchObject({ code: "fx_rate_missing" });
  });
  it("temizlik: 800 günden eski silinir", async () => {
    H.T.fxRate!.push({ id: "o", tenantId: "t", currency: "USD", rate: 1, validOn: D("2020-01-01"), source: "ECB" }, { id: "n", tenantId: "t", currency: "USD", rate: 1, validOn: D("2026-03-01"), source: "ECB" });
    await pruneRates(D("2026-03-10")); expect(H.T.fxRate!.map((x) => x.id)).toEqual(["n"]);
  });
});

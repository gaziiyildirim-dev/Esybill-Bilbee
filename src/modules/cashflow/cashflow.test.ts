import { describe, expect, it } from "vitest";
import { averageDelayDays, buildCashflow } from "./cashflow";

const NOW = new Date("2026-03-04T10:00:00Z"); // Çarşamba; hafta başı 2026-03-02
const d = (s: string) => new Date(s + "T00:00:00Z");

describe("averageDelayDays", () => {
  it("ortalama; erken ödeme 0; uç değer 60'a kırpılır; örnek yoksa 0", () => {
    expect(averageDelayDays([])).toBe(0);
    expect(averageDelayDays([{ dueDate: d("2026-01-01"), paidAt: d("2026-01-11") }, { dueDate: d("2026-01-01"), paidAt: d("2025-12-20") }])).toBe(5);
    expect(averageDelayDays([{ dueDate: d("2026-01-01"), paidAt: d("2027-01-01") }])).toBe(60);
  });
});
describe("buildCashflow", () => {
  it("vade + gecikme ilgili haftaya düşer; kümülatif doğru", () => {
    const f = buildCashflow({ now: NOW, delayDays: 7, weeks: 4, inflows: [{ openCents: 10000, dueDate: d("2026-03-10") }], outflows: [{ cents: 4000, dueDate: d("2026-03-05") }] });
    expect(f.weeks[0]!.start.toISOString().slice(0, 10)).toBe("2026-03-02");
    expect(f.weeks[0]!.outCents).toBe(4000);
    expect(f.weeks[2]!.inCents).toBe(10000); // 10 Mart + 7 gün = 17 Mart → 3. hafta
    expect(f.weeks.map((w) => w.cumulativeCents)).toEqual([-4000, -4000, 6000, 6000]);
  });
  it("vadesi geçmiş: overdue toplanır, now+14 gün varsayılır", () => {
    const f = buildCashflow({ now: NOW, delayDays: 30, weeks: 4, inflows: [{ openCents: 500, dueDate: d("2026-02-01") }], outflows: [] });
    expect(f.overdueCents).toBe(500);
    expect(f.weeks[2]!.inCents).toBe(500); // 4 Mart + 14 = 18 Mart → 3. hafta (gecikme eklenmez)
  });
  it("ufuk dışı ayrı toplanır; geçmişe düşen çıkış bugüne çekilir; sıfır/negatif yok sayılır", () => {
    const f = buildCashflow({ now: NOW, delayDays: 0, weeks: 2, inflows: [{ openCents: 900, dueDate: d("2027-01-01") }, { openCents: 0, dueDate: null }], outflows: [{ cents: 70, dueDate: d("2027-01-01") }, { cents: 30, dueDate: d("2026-01-01") }, { cents: -5, dueDate: NOW }] });
    expect(f.beyondInCents).toBe(900); expect(f.beyondOutCents).toBe(70);
    expect(f.weeks[0]!.outCents).toBe(30);
  });
  it("vadesiz açık fatura bugün sayılır; hafta sayısı 1..26 ile sınırlı", () => {
    const f = buildCashflow({ now: NOW, delayDays: 0, weeks: 999, inflows: [{ openCents: 100, dueDate: null }], outflows: [] });
    expect(f.weeks).toHaveLength(26); expect(f.weeks[0]!.inCents).toBe(100);
    expect(buildCashflow({ now: NOW, delayDays: 0, weeks: 0, inflows: [], outflows: [] }).weeks).toHaveLength(1);
  });
});

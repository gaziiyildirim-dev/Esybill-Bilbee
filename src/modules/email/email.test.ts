import { describe, it, expect } from "vitest";
import { TEMPLATE_DICTS, renderEmail, langForCountry } from "./templates";
import { LANGS } from "../../i18n/config";

describe("e-posta şablonları", () => {
  it("7 dilde tüm şablonlar var ve yer tutucu kalmaz", () => {
    for (const l of LANGS) for (const id of Object.keys(TEMPLATE_DICTS.de) as (keyof typeof TEMPLATE_DICTS.de)[]) {
      const m = renderEmail(id, l, { company: "ACME", no: "RE-1", name: "X", amount: "1,00 €", due: "01.01.", tracking: "T1", level: 1 });
      expect(m.subject + m.text).not.toMatch(/\{\w+\}/);
      expect(m.text.length).toBeGreaterThan(20);
    }
  });
  it("ülkeden dil", () => {
    expect(langForCountry("tr", "de")).toBe("tr");
    expect(langForCountry("FR", "en")).toBe("en");
    expect(langForCountry(undefined, "es")).toBe("es");
  });
});

import { withReminderExtra } from "./templates";
describe("hatırlatma ücret/faiz satırı", () => {
  it("imzadan önce eklenir, tüm dillerde", () => {
    for (const l of LANGS) {
      const base = renderEmail("reminder", l, { company: "ACME", no: "RE-1", name: "X", amount: "1 €", due: "d", level: 1 }).text;
      const t = withReminderExtra(base, l, "5,00 €", "0,40 €");
      expect(t).toContain("5,00 €");
      expect(t).toContain("0,40 €");
      expect(t.endsWith("ACME")).toBe(true);
      expect(t.indexOf("5,00 €")).toBeLessThan(t.lastIndexOf("ACME"));
    }
  });
});

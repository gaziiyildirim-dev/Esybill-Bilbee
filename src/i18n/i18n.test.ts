import { describe, it, expect } from "vitest";
import { de } from "./dict/de";
import { en } from "./dict/en";
import { tr } from "./dict/tr";
import { zh } from "./dict/zh";
import { tw } from "./dict/tw";
import { ar } from "./dict/ar";
import { ru } from "./dict/ru";
import { es } from "./dict/es";
import { LANGS, RTL, fromAcceptLanguage } from "./config";
import { makeT, errorText } from "./translate";
import { AppError } from "../modules/core/errors";
import { reason, reasonText } from "./reasons";

const all = { de, en, tr, zh, tw, ar, ru, es } as const;
const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort().join(",");

describe("i18n", () => {
  it("8 dil tanımlı", () => expect([...LANGS].sort()).toEqual(Object.keys(all).sort()));
  for (const [lang, d] of Object.entries(all)) {
    it(`${lang}: tüm anahtarlar var, yer tutucular aynı, boş değer yok`, () => {
      expect(Object.keys(d).sort()).toEqual(Object.keys(de).sort());
      for (const k of Object.keys(de) as (keyof typeof de)[]) {
        expect(ph(d[k]), `${lang}:${k}`).toBe(ph(de[k]));
        expect(d[k].trim().length, `${lang}:${k}`).toBeGreaterThan(0);
      }
    });
  }
  it("yalnızca Arapça RTL", () => expect([...RTL]).toEqual(["ar"]));
  it("Accept-Language ilk desteklenen dili seçer", () => {
    expect(fromAcceptLanguage("tr-TR,tr;q=0.9,en;q=0.8")).toBe("tr");
    expect(fromAcceptLanguage("fr-FR,es;q=0.8")).toBe("es");
    expect(fromAcceptLanguage("fr-FR")).toBeNull();
    expect(fromAcceptLanguage("zh-TW,zh;q=0.9")).toBe("tw");
    expect(fromAcceptLanguage("zh-Hant-HK")).toBe("tw");
    expect(fromAcceptLanguage("zh-CN,zh;q=0.9")).toBe("zh");
    expect(fromAcceptLanguage("zh")).toBe("zh");
  });
  it("AppError parametreleri ve para biçimi", () => {
    const e = new AppError("seat_limit", { limit: 3, upgrade: "TEAM" });
    expect(errorText(e, makeT("en"))).toContain("3");
    expect(makeT("de")("r.sum_mismatch", { netCents: 10000, taxCents: 1900, grossCents: 12000 })).toContain("100,00");
    expect(errorText(new Error("secret db detail"), makeT("en"))).toBe(en["err.unknown"]);
  });
  it("denetim notu kodu çevrilir, eski metin korunur", () => {
    expect(reasonText(reason("low_conf", { v: "0.70" }), makeT("ru"))).toContain("0.70");
    expect(reasonText("eski düz metin", makeT("de"))).toBe("eski düz metin");
  });
});

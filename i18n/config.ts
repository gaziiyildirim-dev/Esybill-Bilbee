export const LANGS = ["de", "en", "tr", "zh", "tw", "ar", "ru", "es"] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = "de";
export const RTL = new Set<Lang>(["ar"]);

/** Kendi dilindeki adlar (dil seçicide gösterilir). */
export const LANG_NAMES: Record<Lang, string> = {
  de: "Deutsch", en: "English", tr: "Türkçe", zh: "简体中文", tw: "繁體中文", ar: "العربية", ru: "Русский", es: "Español",
};

/** Intl yerel ayarları. Arapça için Latin rakamlar (tutarlar iş belgelerinde okunaklı kalsın). */
export const LOCALES: Record<Lang, string> = {
  de: "de-DE", en: "en-GB", tr: "tr-TR", zh: "zh-CN", tw: "zh-TW", ar: "ar-u-nu-latn", ru: "ru-RU", es: "es-ES",
};

export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

/** "tr-TR,tr;q=0.9,en;q=0.8" → ilk desteklenen dil. zh-TW/zh-HK/zh-MO/zh-Hant → tw, diğer zh → zh. */
export function fromAcceptLanguage(h: string | null | undefined): Lang | null {
  if (!h) return null;
  for (const part of h.split(",")) {
    const tag = part.split(";")[0]!.trim().toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(tag)) return "tw";
    const code = tag.split("-")[0]!;
    if (isLang(code)) return code;
  }
  return null;
}

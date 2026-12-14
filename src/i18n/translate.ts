import { de, type Dict, type Key } from "./dict/de";
import { en } from "./dict/en";
import { tr } from "./dict/tr";
import { zh } from "./dict/zh";
import { tw } from "./dict/tw";
import { ar } from "./dict/ar";
import { ru } from "./dict/ru";
import { es } from "./dict/es";
import { money } from "./format";
import { DEFAULT_LANG, type Lang } from "./config";
import { AppError } from "../modules/core/errors";

const DICTS: Record<Lang, Dict> = { de, en, tr, zh, tw, ar, ru, es };
export type Params = Record<string, string | number>;
export type T = (key: Key, params?: Params) => string;

export function makeT(lang: Lang): T {
  const dict = DICTS[lang] ?? DICTS[DEFAULT_LANG];
  return (key, params) => {
    const raw = dict[key] ?? de[key] ?? key;
    return raw.replace(/\{(\w+)\}/g, (_, p: string) => {
      const v = params?.[p];
      if (v === undefined) return `{${p}}`;
      return p.endsWith("Cents") && typeof v === "number" ? money(v, lang) : String(v);
    });
  };
}

/** Herhangi bir hatayı kullanıcının dilinde metne çevirir. */
export function errorText(e: unknown, t: T): string {
  if (e instanceof AppError) {
    const key = `err.${e.code}` as Key;
    return key in de ? t(key, e.params) : t("err.unknown");
  }
  return t("err.unknown");
}

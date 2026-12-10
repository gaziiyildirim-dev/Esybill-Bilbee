import { cookies, headers } from "next/headers";
import { DEFAULT_LANG, fromAcceptLanguage, isLang, type Lang } from "./config";
import { makeT, type T } from "./translate";

export const LANG_COOKIE = "lang";

export async function getLang(): Promise<Lang> {
  const c = (await cookies()).get(LANG_COOKIE)?.value;
  if (isLang(c)) return c;
  return fromAcceptLanguage((await headers()).get("accept-language")) ?? DEFAULT_LANG;
}

export async function getT(): Promise<{ t: T; lang: Lang }> {
  const lang = await getLang();
  return { t: makeT(lang), lang };
}

import { LOCALES, type Lang } from "./config";

export const money = (cents: number | bigint, lang: Lang) =>
  new Intl.NumberFormat(LOCALES[lang], { style: "currency", currency: "EUR" }).format(Number(cents) / 100);

export const dateFmt = (d: Date | null | undefined, lang: Lang) =>
  d ? new Intl.DateTimeFormat(LOCALES[lang], { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(d) : "–";

export const percent = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)} %`;

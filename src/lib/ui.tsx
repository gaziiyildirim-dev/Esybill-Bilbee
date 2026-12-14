import { getT } from "@/i18n/server";
import { money, dateFmt } from "@/i18n/format";
import type { Key } from "@/i18n/dict/de";

/** Sunucu bileşenlerinde dile göre biçimleyiciler. */
export async function getFmt() {
  const { t, lang } = await getT();
  return { t, lang, eur: (c: number | bigint) => money(c, lang), date: (d: Date | null | undefined) => dateFmt(d, lang) };
}

const BADGE: Record<string, string> = {
  NEW: "blue", CONFIRMED: "blue", PACKED: "amber", SHIPPED: "green", DELIVERED: "green", CANCELLED: "gray", RETURNED: "red",
  PARSED: "green", NEEDS_REVIEW: "amber", APPROVED: "green", REJECTED: "gray", RECEIVED: "blue",
  ACTIVE: "green", DRAFT: "amber", PAUSED: "gray", INVOICE: "blue", CREDIT_NOTE: "red",
};
export async function Badge({ v }: { v: string }) {
  const { t } = await getT();
  const key = `st.${v}` as Key;
  let label: string = v;
  try { const x = t(key); if (x !== key) label = x; } catch { /* keep raw */ }
  return <span className={`badge ${BADGE[v] ?? "gray"}`}>{label}</span>;
}

export function Notice({ msg, kind = "info" }: { msg?: string; kind?: "info" | "error" }) {
  if (!msg) return null;
  return <div className={`notice ${kind}`}>{msg}</div>;
}

export const enc = (s: string) => encodeURIComponent(s);

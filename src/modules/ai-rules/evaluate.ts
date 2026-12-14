import type { T } from "../../i18n/translate";
import type { Lang } from "../../i18n/config";
import type { Key } from "../../i18n/dict/de";
import { money } from "../../i18n/format";
import type { RuleDefinition } from "./rule-schema";

export interface OrderContext {
  shippingCountry: string;
  totalCents: number;
  channel: string;
  skus: string[];
}

type Cond = RuleDefinition["conditions"][number];
const arr = (v: string | string[]) => (Array.isArray(v) ? v : [v]).map((x) => x.toUpperCase());

export function matches(c: Cond, ctx: OrderContext): boolean {
  switch (c.field) {
    case "shippingCountry": {
      const v = arr(c.value);
      const has = v.includes(ctx.shippingCountry.toUpperCase());
      return c.op === "neq" ? !has : has;
    }
    case "channel":
      return arr(c.value).includes(ctx.channel.toUpperCase());
    case "sku": {
      const v = arr(c.value);
      return ctx.skus.some((s) => v.includes(s.toUpperCase()));
    }
    case "totalCents":
      switch (c.op) {
        case "gt": return ctx.totalCents > c.value;
        case "gte": return ctx.totalCents >= c.value;
        case "lt": return ctx.totalCents < c.value;
        case "lte": return ctx.totalCents <= c.value;
        case "eq": return ctx.totalCents === c.value;
      }
  }
}

/** Tüm koşullar AND. Koşulsuz kural her zaman eşleşir. */
export const evaluate = (def: RuleDefinition, ctx: OrderContext) => def.conditions.every((c) => matches(c, ctx));

/** Onay ekranı için insan okur özet (Türkçe). Kullanıcı AI'nın ne anladığını görmeden kural aktif olmaz. */
export function describeRule(def: RuleDefinition, t: T, lang: Lang): string {
  const trig = t(({ "order.created": "rd.trig.created", "order.paid": "rd.trig.paid", "order.shipped": "rd.trig.shipped" } as const)[def.trigger]);
  const conds = def.conditions.map((c) => {
    const v = Array.isArray(c.value) ? c.value.join(", ") : String(c.value);
    switch (c.field) {
      case "shippingCountry": return t(c.op === "neq" ? "rd.c.countryNot" : "rd.c.country", { v });
      case "channel": return t("rd.c.channel", { v });
      case "sku": return t("rd.c.sku", { v });
      case "totalCents": return t(`rd.c.${c.op}` as Key, { v: money(c.value as number, lang) });
    }
  });
  const acts = def.actions.map((a) => {
    switch (a.type) {
      case "set_free_shipping": return t("rd.a.free");
      case "create_label": return t("rd.a.label", { carrier: a.carrier });
      case "issue_invoice": return t("rd.a.invoice", { format: a.format });
      case "email_invoice_to_customer": return t("rd.a.email");
      case "add_tag": return t("rd.a.tag", { tag: a.tag });
    }
  });
  return `${trig}${conds.length ? `, ${conds.join(" · ")}` : ""} → ${acts.join(" → ")}`;
}

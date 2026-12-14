import { z } from "zod";

/**
 * AI'nın doğal dilden ürettiği kural bu şemaya UYMAK zorunda.
 * Şemaya uymayan çıktı reddedilir; geçerli olanlar da kullanıcı onayı olmadan ACTIVE olmaz.
 */
export const Condition = z.discriminatedUnion("field", [
  z.object({ field: z.literal("shippingCountry"), op: z.enum(["eq", "neq", "in"]), value: z.union([z.string(), z.array(z.string())]) }),
  z.object({ field: z.literal("totalCents"), op: z.enum(["gt", "gte", "lt", "lte", "eq"]), value: z.number().int() }),
  z.object({ field: z.literal("channel"), op: z.enum(["eq", "in"]), value: z.union([z.string(), z.array(z.string())]) }),
  z.object({ field: z.literal("sku"), op: z.enum(["eq", "in"]), value: z.union([z.string(), z.array(z.string())]) }),
]);

const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_free_shipping") }),
  z.object({ type: z.literal("create_label"), carrier: z.enum(["DHL", "DPD", "HERMES", "GLS", "DP"]) }),
  z.object({ type: z.literal("issue_invoice"), format: z.enum(["ZUGFERD", "XRECHNUNG", "NONE"]) }),
  z.object({ type: z.literal("email_invoice_to_customer") }),
  z.object({ type: z.literal("add_tag"), tag: z.string().max(40) }),
]);

export const RuleDefinition = z.object({
  trigger: z.enum(["order.created", "order.paid", "order.shipped"]),
  conditions: z.array(Condition).max(10),
  actions: z.array(Action).min(1).max(10),
});

export type RuleDefinition = z.infer<typeof RuleDefinition>;

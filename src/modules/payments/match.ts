export interface OpenInvoice { id: string; number: string; openCents: number; buyerName: string }

/** Fatura no. (RE-2026-00007 veya boşluk/ayraç farkları) metinden çıkarılır. */
export function extractInvoiceNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toUpperCase().matchAll(/RE[\s\-_/]*(\d{4})[\s\-_/]*(\d{1,6})/g)) out.add(`RE-${m[1]}-${m[2]!.padStart(5, "0")}`);
  return [...out];
}

export interface MatchResult { invoiceId: string | null; status: "MATCHED" | "UNMATCHED"; note?: "exact" | "partial" | "over" | "amount_only" }

/**
 * Deterministik eşleştirme (AI yok):
 * 1) Referansta fatura no. varsa → o faturaya (tutar tam/kısmi/fazla notuyla) MATCHED.
 * 2) Yoksa: tutarı tam eşleşen TEK açık fatura + alıcı adı ödeyen adıyla örtüşüyorsa MATCHED(amount_only).
 * 3) Aksi halde UNMATCHED → elle atanır.
 */
export function matchPayment(p: { amountCents: number; reference: string; payerName?: string }, open: OpenInvoice[]): MatchResult {
  const nums = extractInvoiceNumbers(p.reference);
  const hit = nums.map((n) => open.find((o) => o.number === n)).filter((x): x is OpenInvoice => !!x);
  if (hit.length === 1) {
    const o = hit[0]!;
    return { invoiceId: o.id, status: "MATCHED", note: p.amountCents === o.openCents ? "exact" : p.amountCents < o.openCents ? "partial" : "over" };
  }
  if (hit.length === 0) {
    const same = open.filter((o) => o.openCents === p.amountCents);
    const payer = (p.payerName ?? "").toLowerCase();
    if (same.length === 1 && payer && same[0]!.buyerName.toLowerCase().split(/\s+/).filter((w) => w.length > 2).some((w) => payer.includes(w)))
      return { invoiceId: same[0]!.id, status: "MATCHED", note: "amount_only" };
  }
  return { invoiceId: null, status: "UNMATCHED" };
}

export const openAmount = (inv: { grossCents: number; paidCents: number }, paymentsCents: number, creditsCents: number) =>
  inv.grossCents - inv.paidCents - paymentsCents - creditsCents;

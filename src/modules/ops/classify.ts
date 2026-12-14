/** Hata teşhisi: deterministik (LLM yok). Güvenli otomatik düzeltme yalnızca geçici hatalarda yapılır. */
export type Category = "NETWORK" | "RATE_LIMIT" | "AUTH" | "DATA" | "UNKNOWN";

export function classifyError(msg: string): Category {
  const m = msg.toLowerCase();
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[_ ]grant|invalid[_ ]token|token (has )?expired|access denied|invalid[_ ]client|credentials/.test(m)) return "AUTH";
  if (/\b429\b|rate.?limit|throttl|too many requests|quota/.test(m)) return "RATE_LIMIT";
  if (/econnreset|etimedout|enotfound|eai_again|econnrefused|epipe|fetch failed|timed? ?out|socket hang up|network|bad gateway|service unavailable|gateway timeout|\b50[0234]\b/.test(m)) return "NETWORK";
  if (/validation|zod|schema|parse|unexpected token|invalid (json|payload|data)|missing|required|malformed|not a valid/.test(m)) return "DATA";
  return "UNKNOWN";
}

/** Kaç otomatik deneme güvenli? AUTH/DATA: 0 (insan gerekir; körü körüne yeniden denemek zarar verir/boşuna). */
export const MAX_ATTEMPTS: Record<Category, number> = { NETWORK: 3, RATE_LIMIT: 3, UNKNOWN: 1, AUTH: 0, DATA: 0 };

const BASE_MIN = [5, 15, 60];
export function backoffMs(category: Category, attempts: number): number {
  const m = BASE_MIN[Math.min(attempts, BASE_MIN.length - 1)]!;
  return m * 60_000 * (category === "RATE_LIMIT" ? 2 : 1);
}

/** Kayda yazılacak mesajdan gizli bilgileri at (token, uzun rastgele diziler, URL sorgu parametreleri, e-posta). */
export function sanitizeMessage(raw: string): string {
  return raw
    .replace(/(bearer|basic)\s+[a-z0-9._~+/=-]+/gi, "$1 ***")
    .replace(/https?:\/\/[^\s"')]+/gi, (u) => u.split("?")[0]!)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "***@***")
    .replace(/\b[A-Za-z0-9_\-+/=]{32,}\b/g, "***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

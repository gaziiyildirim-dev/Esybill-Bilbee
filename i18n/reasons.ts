import type { Key } from "./dict/de";
import type { T } from "./translate";

/** Denetim notları DB'de dilden bağımsız saklanır: "kod" veya "kod?param=değer&…". */
export function reason(code: string, params: Record<string, string | number> = {}): string {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  return q ? `${code}?${q}` : code;
}

export function reasonText(stored: string, t: T): string {
  const [code, q] = stored.split("?");
  const key = `r.${code}` as Key;
  const params = Object.fromEntries(new URLSearchParams(q ?? ""));
  const out = t(key, params);
  return out === key ? stored : out; // eski (çevrilmemiş) kayıtlar olduğu gibi gösterilir
}

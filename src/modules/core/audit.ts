import { createHash } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);

/** Anahtarları sıralayarak deterministik JSON üretir (hash tekrarlanabilir olsun). */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
    .join(",")}}`;
}

export function computeHash(prevHash: string, payload: unknown): string {
  return createHash("sha256").update(prevHash + canonicalize(payload)).digest("hex");
}

export interface ChainEntry {
  prevHash: string;
  hash: string;
  payload: unknown;
}

/** Zincirin bozulup bozulmadığını doğrular (GoBD denetimi için). */
export function verifyChain(entries: ChainEntry[]): { ok: true } | { ok: false; brokenAt: number } {
  let prev = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.prevHash !== prev || computeHash(e.prevHash, e.payload) !== e.hash) {
      return { ok: false, brokenAt: i };
    }
    prev = e.hash;
  }
  return { ok: true };
}

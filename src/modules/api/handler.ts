import { allowShared } from "../core/rate-limit";
import { AppError } from "../core/errors";
import { can, type Permission } from "../core/rbac";
import { authenticateApiKey, type ApiPrincipal } from "./api-keys";

export const RATE = { max: 120, windowMs: 60_000 };
const HEAD = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEAD, ...extra } });
const err = (status: number, code: string, extra: Record<string, string> = {}) => json({ error: { code } }, status, extra);

/** Sayfalama: ?limit (1..100, varsayılan 50) + ?cursor (kayıt id'si; sonuncunun id'si next_cursor olarak döner). */
export function pageParams(url: URL) {
  const n = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(n) ? Math.min(100, Math.max(1, Math.trunc(n))) : 50;
  const cursor = url.searchParams.get("cursor")?.slice(0, 40) || undefined;
  return { limit, cursor };
}
export const pageOut = <T extends { id: string }>(rows: T[], limit: number) => ({ data: rows.slice(0, limit), next_cursor: rows.length > limit ? rows[limit - 1]!.id : null });

/** Ortak sarmalayıcı: kimlik doğrulama → hız sınırı → yetki → iş mantığı → tek tip hata zarfı. Hiçbir iç hata ayrıntısı dışarı sızmaz. */
export function api(perm: Permission, fn: (p: ApiPrincipal, req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<Record<string, string>> }) => {
    try {
      const p = await authenticateApiKey(req.headers.get("authorization"));
      if (!p || p.mcp) return err(401, "unauthorized", { "www-authenticate": "Bearer" }); // MCP anahtarı REST'te geçersiz (ayrı yüzey)
      if (!(await allowShared(`api:${p.keyId}`, RATE.max, RATE.windowMs))) return err(429, "rate_limited", { "retry-after": "60" });
      if (!can({ role: "CUSTOM", perms: p.perms }, perm)) return err(403, "forbidden");
      return await fn(p, req, ctx);
    } catch (e) {
      if (e instanceof AppError) return err(e.code === "not_found" ? 404 : 422, e.code);
      console.error("api error", e instanceof Error ? e.message : String(e));
      return err(500, "internal_error");
    }
  };
}

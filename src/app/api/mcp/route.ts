import { allowShared } from "@/modules/core/rate-limit";
import { authenticateApiKey } from "@/modules/api/api-keys";
import { handleRpc } from "@/modules/mcp/server";
import { emailSender, wormStorage } from "@/lib/deps";

export const runtime = "nodejs";
export const maxDuration = 60;
const H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...H, ...extra } });

/** MCP (Streamable HTTP, durumsuz, yalnızca JSON yanıt). Yalnızca "mcp" işaretli API anahtarı; REST anahtarı burada geçersiz. */
export async function POST(req: Request) {
  const p = await authenticateApiKey(req.headers.get("authorization"));
  if (!p || !p.mcp) return reply({ error: { code: "unauthorized" } }, 401, { "www-authenticate": "Bearer" });
  if (!(await allowShared(`mcp:${p.keyId}`, 60, 60_000))) return reply({ error: { code: "rate_limited" } }, 429, { "retry-after": "60" });
  const raw = await req.text();
  if (raw.length > 100_000) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "too_large" } }, 413);
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse_error" } }, 400); }
  try {
    const out = await handleRpc(msg, p, { wormStorage, emailSender });
    return out ? reply(out) : new Response(null, { status: 202 });
  } catch (e) {
    console.error("mcp error", e instanceof Error ? e.message : String(e));
    return reply({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "internal_error" } }, 500);
  }
}
export const GET = () => new Response(null, { status: 405, headers: { allow: "POST" } });
export const DELETE = () => new Response(null, { status: 405, headers: { allow: "POST" } });

import { zodToJsonSchema } from "zod-to-json-schema";
import type { z } from "zod";
import { prismaBase } from "../core/tenant-db";
import { AppError } from "../core/errors";
import { can } from "../core/rbac";
import { scopeOf } from "../core/scope";
import { TOOLS } from "../agent/tools";
import { proposeAction } from "../agent/agent";
import type { AgentCtx, AgentDeps, AgentTool } from "../agent/types";
import type { ApiPrincipal } from "../api/api-keys";

/** Dış yapay zekâya açılan araçlar: AÇIK izin listesi (yeni bir araç eklenince otomatik sızmaz).
 *  Yazma araçları yalnızca ÖNERİ üretir; onay/red ve çalıştırma yalnızca ERP panelinde bir insanın tıklamasıyla olur (MCP'de onay aracı YOKTUR). */
export const MCP_READ = ["search_orders", "get_order", "find_customers", "stock_status", "receivables_summary", "briefing", "list_incidents", "reorder_suggestions", "compare_suppliers", "list_autopilot", "sales_summary", "margin_summary"] as const;
export const MCP_WRITE = ["add_order_tag", "create_purchase_drafts", "receive_stock", "transfer_stock"] as const;
const ALLOWED = new Set<string>([...MCP_READ, ...MCP_WRITE]);
const MAX_RESULT_CHARS = 8000;
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

const exposed = (p: ApiPrincipal): AgentTool<unknown>[] => TOOLS.filter((t) => ALLOWED.has(t.name) && can({ role: "CUSTOM", perms: p.perms }, t.perm));

export type RpcRes = { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string } };
const ok = (id: unknown, result: unknown): RpcRes => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: unknown, code: number, message: string): RpcRes => ({ jsonrpc: "2.0", id, error: { code, message } });
const text = (s: string, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });

function listTools(p: ApiPrincipal) {
  return exposed(p).map((t) => {
    const { $schema: _s, ...schema } = zodToJsonSchema(t.schema as z.ZodTypeAny, { target: "jsonSchema7", $refStrategy: "none" }) as Record<string, unknown>;
    return {
      name: t.name,
      description: t.kind === "write" ? `${t.description} (Creates a PROPOSAL only; a human must approve it inside the ERP before anything happens.)` : t.description,
      inputSchema: schema,
      annotations: { readOnlyHint: t.kind === "read", destructiveHint: false, openWorldHint: false },
    };
  });
}

/** Anahtar sahibinin (oluşturan kullanıcının) bağlamı: yetkiler = anahtar kapsamları; depo kapsamı = sahibin kapsamı. Sahip artık üye değilse erişim yok (fail-closed). */
async function ctxFor(p: ApiPrincipal, deps: AgentDeps): Promise<AgentCtx> {
  const m = await prismaBase.membership.findFirst({ where: { tenantId: p.tenantId, userId: p.createdById }, select: { warehouseIds: true } });
  if (!m) throw new AppError("no_access");
  return { tenantId: p.tenantId, userId: p.createdById, role: "CUSTOM", perms: p.perms, whScope: scopeOf(m.warehouseIds), deps };
}

async function callTool(p: ApiPrincipal, deps: AgentDeps, name: unknown, args: unknown) {
  const t = typeof name === "string" ? exposed(p).find((x) => x.name === name) : undefined;
  if (!t) return text("unknown_tool", true);
  try {
    const ctx = await ctxFor(p, deps);
    if (t.kind === "read") {
      const s = JSON.stringify(await t.run(ctx, t.schema.parse(args ?? {})));
      return text(s.length <= MAX_RESULT_CHARS ? s : JSON.stringify({ truncated: true, note: "Result too large; narrow the query.", partial: s.slice(0, MAX_RESULT_CHARS) }));
    }
    const v = await proposeAction(ctx, t.name, args ?? {});
    return text(JSON.stringify({ status: "pending_approval", actionId: v.id, expiresAt: v.expiresAt, preview: v.preview, note: "NOT executed. A human must approve this in the ERP (Assistant → pending actions). Do not claim it is done." }));
  } catch (e) {
    if (e instanceof AppError) return text(JSON.stringify({ error: e.code, ...(e.params && Object.keys(e.params).length ? { params: e.params } : {}) }), true);
    if (e && typeof e === "object" && "issues" in e) return text(JSON.stringify({ error: "invalid_arguments", fields: (e as z.ZodError).issues.slice(0, 10).map((i) => i.path.join(".")) }), true);
    console.error("mcp tool error", t.name, e instanceof Error ? e.message : String(e));
    return text(JSON.stringify({ error: "internal" }), true);
  }
}

/** Tek JSON-RPC iletisi. Bildirim (id yok) → null (HTTP 202). Durumsuz: oturum tutulmaz. */
export async function handleRpc(msg: unknown, p: ApiPrincipal, deps: AgentDeps): Promise<RpcRes | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcErr(null, -32600, "invalid_request");
  const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: any };
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcErr(m.id ?? null, -32600, "invalid_request");
  const isNote = m.id === undefined;
  if (isNote) return null; // notifications/initialized, notifications/cancelled … → yok sayılır
  switch (m.method) {
    case "initialize": {
      const asked = m.params?.protocolVersion;
      return ok(m.id, { protocolVersion: (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "saas-erp", version: "1.0.0" }, instructions: "ERP tools. Read tools return data. Write tools only create proposals that a human must approve in the ERP; never state that a proposed change was applied." });
    }
    case "ping": return ok(m.id, {});
    case "tools/list": return ok(m.id, { tools: listTools(p) });
    case "tools/call": return ok(m.id, await callTool(p, deps, m.params?.name, m.params?.arguments));
    default: return rpcErr(m.id, -32601, "method_not_found");
  }
}

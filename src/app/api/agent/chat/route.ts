import { aiConfigured } from "@/modules/core/llm";
import { getContext } from "@/lib/auth";
import { can } from "@/modules/core/rbac";
import { allowShared } from "@/modules/core/rate-limit";
import { AppError } from "@/modules/core/errors";
import { errorText } from "@/i18n/translate";
import { getT } from "@/i18n/server";
import { runAgentTurn } from "@/modules/agent/agent";
import { emailSender, wormStorage } from "@/lib/deps";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const ctx = await getContext();
  const { t } = await getT();
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!can(ctx, "orders:read")) return json({ error: t("err.no_access") }, 403);
  if (!aiConfigured()) return json({ error: t("err.agent_unavailable") }, 503);
  if (!(await allowShared(`agent:${ctx.userId}`, 20, 5 * 60_000))) return json({ error: t("err.agent_failed") }, 429);
  try {
    const body = (await req.json()) as { messages?: unknown };
    const r = await runAgentTurn({ ctx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, whScope: ctx.whScope, deps: { wormStorage, emailSender } }, messages: body.messages });
    return json(r);
  } catch (e) {
    return json({ error: errorText(e instanceof AppError ? e : new AppError("agent_failed"), t) }, 500);
  }
}

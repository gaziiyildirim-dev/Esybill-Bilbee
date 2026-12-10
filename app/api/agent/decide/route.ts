import { getContext } from "@/lib/auth";
import { AppError } from "@/modules/core/errors";
import { errorText } from "@/i18n/translate";
import { getT } from "@/i18n/server";
import { decideAction } from "@/modules/agent/agent";
import { emailSender, wormStorage } from "@/lib/deps";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const ctx = await getContext();
  const { t } = await getT();
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  try {
    const b = (await req.json()) as { id?: unknown; decision?: unknown; via?: unknown };
    if (typeof b.id !== "string" || (b.decision !== "approve" && b.decision !== "reject")) throw new AppError("unknown");
    const r = await decideAction({
      ctx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, whScope: ctx.whScope, deps: { wormStorage, emailSender } },
      id: b.id, decision: b.decision, via: b.via === "voice" ? "voice" : "click",
    });
    const text = r.status === "REJECTED" ? t("agent.rejected") : r.status === "AWAITING_SECOND" ? t("agent.awaitingSecond") : r.message ? t(r.message.key, r.message.params) : "OK";
    return json({ status: r.status, text });
  } catch (e) {
    return json({ error: errorText(e, t) }, e instanceof AppError && e.code === "no_access" ? 403 : 400);
  }
}

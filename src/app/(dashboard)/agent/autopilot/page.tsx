import { getContext } from "@/lib/auth";
import { prismaBase } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import { REQUIRED_APPROVALS, type PolicyCondition } from "@/modules/agent/policy";
import { toolByName } from "@/modules/agent/tools";
import { suggestPolicies } from "@/modules/agent/learn";
import { listNotes } from "@/modules/agent/memory";
import { acceptSuggestionAction, deleteNoteAction, deletePolicyAction, dismissSuggestionAction, pauseAllPoliciesAction, pausePolicyAction, promotePolicyAction, resumePolicyAction } from "@/app/actions";
import type { Key } from "@/i18n/dict/de";

const condText = (c: PolicyCondition) => ("op" in c ? `${c.field} ${c.op} ${Array.isArray(c.value) ? c.value.join("|") : c.value}` : `${c.field} = ${c.value}`);

export default async function Autopilot({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, date } = await getFmt();
  const ctx = await getContext();
  const [policies, suggestions, notes, recent] = await Promise.all([
    prismaBase.agentPolicy.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: "desc" }, take: 50 }),
    suggestPolicies({ tenantId: ctx.tenantId, userId: ctx.userId }),
    listNotes(ctx.tenantId, ctx.userId),
    prismaBase.agentAction.findMany({ where: { tenantId: ctx.tenantId, via: "autopilot" }, orderBy: { decidedAt: "desc" }, take: 30 }),
  ]);
  const admin = can(ctx, "team:manage"), actor = can(ctx, "invoices:issue");
  const title = (tool: string) => t(`agent.tool.${tool}` as Key);
  const reason = (r: string | null) => (r ? t((["expired", "failures", "manual", "pause_all", "no_access"].includes(r) ? `ap.reason.${r}` : "ap.reason.other") as Key) : "");
  return (
    <>
      <h1>{t("ap.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="mute small" style={{ marginBottom: 12 }}>{t("ap.hint")}</div>
      {actor && <form action={pauseAllPoliciesAction}><button style={{ background: "#b42318" }}>■ {t("ap.pauseAll")}</button></form>}

      {suggestions.length > 0 && (
        <>
          <h2>{t("ap.suggestions")}</h2>
          {suggestions.map((s) => (
            <div key={s.signature} className="card">
              <div>{t("ap.suggestText", { tool: title(s.tool), n: s.count, rule: s.conditions.map(condText).join(" · ") })}</div>
              <div className="row">
                <form action={acceptSuggestionAction}><input type="hidden" name="signature" value={s.signature} /><button>{t("ap.accept")}</button></form>
                <form action={dismissSuggestionAction}><input type="hidden" name="signature" value={s.signature} /><button className="sec">{t("ap.dismiss")}</button></form>
              </div>
            </div>
          ))}
        </>
      )}

      {policies.length === 0 ? <p className="mute">{t("ap.none")}</p> : (
        <table>
          <thead><tr><th>{t("ap.col.name")}</th><th>{t("ap.col.mode")}</th><th>{t("ap.col.trust")}</th><th className="r">{t("ap.col.done")}</th><th className="r">{t("ap.col.cap")}</th><th>{t("ap.col.expires")}</th><th></th></tr></thead>
          <tbody>
            {policies.map((p) => {
              const need = REQUIRED_APPROVALS[toolByName(p.tool)?.risk === "high" ? "high" : "normal"];
              const conds = (p.conditions as unknown as PolicyCondition[]).map(condText).join(" · ");
              return (
                <tr key={p.id}>
                  <td><b>{p.name}</b><div className="mute small">{title(p.tool)}{Object.keys(p.args as object).length ? ` ${JSON.stringify(p.args)}` : ""}{conds ? ` · ${conds}` : ""}</div></td>
                  <td>{t(`ap.mode.${p.mode}` as Key)}{p.pausedReason && <div className="mute small">{reason(p.pausedReason)}</div>}</td>
                  <td>{t("ap.trustOf", { have: p.approvals, need })}</td>
                  <td className="r">{p.executedTotal}</td>
                  <td className="r">{p.maxPerDay}</td>
                  <td>{date(p.expiresAt)}</td>
                  <td>
                    <div className="row">
                      {p.mode !== "AUTO" && p.mode !== "PAUSED" && (admin
                        ? <form action={promotePolicyAction}><input type="hidden" name="id" value={p.id} /><button disabled={p.approvals < need}>{t("ap.promote")}</button></form>
                        : <span className="mute small">{t("ap.needAdmin")}</span>)}
                      {p.mode !== "PAUSED" && actor && <form action={pausePolicyAction}><input type="hidden" name="id" value={p.id} /><button className="sec">{t("ap.pause")}</button></form>}
                      {p.mode === "PAUSED" && actor && <form action={resumePolicyAction}><input type="hidden" name="id" value={p.id} /><button className="sec">{t("ap.resume")}</button></form>}
                      {actor && <form action={deletePolicyAction}><input type="hidden" name="id" value={p.id} /><button className="sec">{t("ap.delete")}</button></form>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <h2>{t("ap.recent")}</h2>
      <table>
        <tbody>
          {recent.map((a) => (
            <tr key={a.id}><td className="mute">{a.decidedAt ? date(a.decidedAt) : ""}</td><td>{title(a.tool)}</td><td>{(a.preview as { value: string }[])[0]?.value}</td><td>{a.status === "EXECUTED" ? "✓" : `✗ ${a.error ?? ""}`}</td></tr>
          ))}
        </tbody>
      </table>

      <h2>{t("ap.memory")}</h2>
      {notes.length === 0 ? <p className="mute">{t("ap.memoryEmpty")}</p> : (
        <table><tbody>{notes.map((n) => (
          <tr key={n.id}><td>{n.text}</td><td><form action={deleteNoteAction}><input type="hidden" name="id" value={n.id} /><button className="sec">{t("ap.delete")}</button></form></td></tr>
        ))}</tbody></table>
      )}
    </>
  );
}

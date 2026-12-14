import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { createRule, setRule } from "@/app/actions";
import { describeRule } from "@/modules/ai-rules/evaluate";
import { RuleDefinition } from "@/modules/ai-rules/rule-schema";
import { Badge, Notice, getFmt } from "@/lib/ui";

export default async function Rules({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string; draft?: string; a?: string }> }) {
  const sp = await searchParams;
  const { t, lang } = await getFmt();
  const ctx = await getContext();
  const rules = await tenantDb(ctx.tenantId).automationRule.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  const canWrite = can(ctx, "rules:write");
  const assumptions = sp.a ? sp.a.split("|").filter(Boolean) : [];

  return (
    <>
      <h1>{t("ru.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {canWrite && (
        <form action={createRule} className="card">
          <label>{t("ru.label")}</label>
          <textarea name="text" required maxLength={500} placeholder={t("ru.ph")} />
          <p><button type="submit">{t("ru.understand")}</button> <span className="mute small">{t("ru.hint")}</span></p>
        </form>
      )}
      <h2>{t("ru.title")}</h2>
      <table>
        <tbody>
          {rules.map((r) => {
            const def = RuleDefinition.safeParse(r.definition);
            const isDraft = r.id === sp.draft;
            return (
              <tr key={r.id} style={isDraft ? { background: "#fffbea" } : undefined}>
                <td style={{ width: 100 }}><Badge v={r.status} /></td>
                <td>
                  <b>{r.name}</b>
                  <div>{def.success ? describeRule(def.data, t, lang) : <span className="warn">{t("ru.invalid")}</span>}</div>
                  <div className="mute small">„{r.sourceText}“</div>
                  {isDraft && assumptions.length > 0 && (
                    <ul className="reasons">{assumptions.map((x) => <li key={x}>{t("ru.assume", { v: x })}</li>)}</ul>
                  )}
                  {isDraft && <div className="warn small">{t("ru.check")}</div>}
                </td>
                <td style={{ width: 160 }}>
                  {canWrite && def.success && (
                    <form action={setRule}>
                      <input type="hidden" name="ruleId" value={r.id} />
                      {r.status === "ACTIVE"
                        ? <><input type="hidden" name="status" value="PAUSED" /><button className="sec">{t("ru.pause")}</button></>
                        : <><input type="hidden" name="status" value="ACTIVE" /><button>{t("ru.activate")}</button></>}
                    </form>
                  )}
                </td>
              </tr>
            );
          })}
          {!rules.length && <tr><td className="mute">{t("ru.empty")}</td></tr>}
        </tbody>
      </table>
    </>
  );
}

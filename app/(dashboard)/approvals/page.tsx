import { getContext } from "@/lib/auth";
import { Notice, getFmt } from "@/lib/ui";
import { listSecondApprovals } from "@/modules/agent/four-eyes";
import { decideApprovalAction } from "@/app/actions";
import { can } from "@/modules/core/rbac";
import type { Key } from "@/i18n/dict/de";

export default async function Approvals({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const items = await listSecondApprovals({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms });
  const canDecide = can(ctx, "invoices:issue");
  return (
    <>
      <h1>{t("appr.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="mute small" style={{ marginBottom: 12 }}>{t("appr.hint")}</div>
      {items.length === 0 ? <div className="card">{t("appr.none")}</div> : items.map((a) => (
        <div key={a.id} className="card" style={{ marginBottom: 12 }}>
          <b>{t(`agent.tool.${a.tool}` as Key)}</b>{a.amountCents != null && <> · {eur(a.amountCents)}</>}
          <table><tbody>{a.preview.map((l, i) => <tr key={i}><td className="mute">{t(l.label)}</td><td>{l.value}</td></tr>)}</tbody></table>
          <div className="mute small">{t("appr.by", { name: a.requestedBy })} · {date(a.expiresAt)}</div>
          <div className="small">{a.firstApprover ? t("appr.first", { name: a.firstApprover }) : t("appr.waitFirst")}</div>
          {canDecide && (a.canAct ? (
            <form action={decideApprovalAction} style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <input type="hidden" name="id" value={a.id} />
              <button name="decision" value="approve">{t("appr.approve")}</button>
              <button name="decision" value="reject" className="sec">{t("appr.reject")}</button>
            </form>
          ) : <div className="mute small" style={{ marginTop: 8 }}>{t("appr.ownFirst")}</div>)}
        </div>
      ))}
    </>
  );
}

import { getContext } from "@/lib/auth";
import { prismaBase } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import { knownFix } from "@/modules/ops/incident-service";
import { ignoreIncidentAction, retryIncidentAction } from "@/app/actions";
import type { Key } from "@/i18n/dict/de";

export default async function Incidents({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, date } = await getFmt();
  const ctx = await getContext();
  const [open, resolved] = await Promise.all([
    prismaBase.incident.findMany({ where: { tenantId: ctx.tenantId, status: { in: ["OPEN", "NEEDS_HUMAN"] } }, orderBy: { lastSeenAt: "desc" }, take: 50 }),
    prismaBase.incident.findMany({ where: { tenantId: ctx.tenantId, status: "RESOLVED" }, orderBy: { resolvedAt: "desc" }, take: 10 }),
  ]);
  const ids = [...open, ...resolved].filter((r) => r.kind === "CHANNEL_SYNC").map((r) => r.entityId);
  const chans = ids.length ? await prismaBase.channel.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, name: true } }) : [];
  const name = new Map(chans.map((c) => [c.id, c.name]));
  const what = (r: { kind: string; entityId: string }) => t(`inc.kind.${r.kind}` as Key, { name: name.get(r.entityId) ?? r.entityId.slice(0, 8) });
  const manage = can(ctx, "channels:manage");
  const known = new Map<string, number>();
  for (const r of open) known.set(r.id, (await knownFix(ctx.tenantId, r.kind, r.category))?.times ?? 0);
  return (
    <>
      <h1>{t("inc.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="mute small" style={{ marginBottom: 12 }}>{t("inc.hint")}</div>
      {open.length === 0 ? <div className="card">{t("inc.none")}</div> : (
        <div className="card" style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>{t("inc.col.what")}</th><th>{t("inc.col.status")}</th><th>{t("inc.col.cause")}</th><th>{t("inc.col.tries")}</th><th>{t("inc.col.seen")}</th><th /></tr></thead>
            <tbody>
              {open.map((r) => (
                <tr key={r.id}>
                  <td>{what(r)}<div className="mute small">{r.message}</div></td>
                  <td>{t(`inc.status.${r.status}` as Key)}</td>
                  <td>{t(`inc.cat.${r.category}` as Key)}{known.get(r.id) ? <div className="mute small">{t("inc.known", { n: known.get(r.id)! })}</div> : null}</td>
                  <td>{r.attempts} · ×{r.occurrences}</td>
                  <td>{date(r.lastSeenAt)}</td>
                  <td>
                    {manage && (
                      <div style={{ display: "flex", gap: 6 }}>
                        <form action={retryIncidentAction}><input type="hidden" name="id" value={r.id} /><button>{t("inc.retry")}</button></form>
                        <form action={ignoreIncidentAction}><input type="hidden" name="id" value={r.id} /><button className="sec">{t("inc.ignore")}</button></form>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resolved.length > 0 && (
        <>
          <h2>{t("inc.resolved")}</h2>
          <div className="card">
            {resolved.map((r) => <div key={r.id} className="small">✓ {what(r)} · {r.resolvedAt ? date(r.resolvedAt) : ""}</div>)}
          </div>
        </>
      )}
    </>
  );
}

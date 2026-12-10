import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { createRecurringAction, deleteRecurringAction, toggleRecurringAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";

export default async function Recurring({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const write = can(ctx, "invoices:issue");
  const db = tenantDb(ctx.tenantId);
  const [items, customers] = await Promise.all([
    db.recurringInvoice.findMany({ orderBy: { nextRunAt: "asc" }, take: 200, include: { customer: { select: { name: true } } } }),
    db.customer.findMany({ orderBy: { name: "asc" }, take: 500, select: { id: true, name: true } }),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <h1>{t("rec.title")}</h1>
      <div className="mute small">{t("rec.hint")}</div>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {write && (
        <form action={createRecurringAction} className="card">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 8 }}>
            <div><label>{t("rec.name")}</label><input name="name" required minLength={2} maxLength={80} /></div>
            <div><label>{t("rec.customer")}</label><select name="customerId" required>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div><label>{t("rec.interval")}</label><select name="interval">{(["MONTHLY", "QUARTERLY", "YEARLY"] as const).map((i) => <option key={i} value={i}>{t(`rec.${i}` as Key)}</option>)}</select></div>
            <div><label>{t("rec.first")}</label><input type="date" name="first" defaultValue={today} min={today} required /></div>
          </div>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "3fr 1fr 1.5fr 1fr", gap: 8, marginTop: 8 }}>
              <input name={`n${i}`} placeholder={t("rec.item")} required={i === 0} maxLength={200} />
              <input name={`q${i}`} type="number" min={1} defaultValue={1} aria-label={t("rec.qty")} />
              <input name={`p${i}`} type="number" step="0.01" min={0} placeholder={t("rec.price")} required={i === 0} />
              <select name={`x${i}`} defaultValue="19" aria-label={t("rec.tax")}><option value="19">19 %</option><option value="7">7 %</option><option value="0">0 %</option></select>
            </div>
          ))}
          <label className="small" style={{ display: "block", margin: "8px 0" }}><input type="checkbox" name="autoEmail" defaultChecked /> {t("rec.autoEmail")}</label>
          <button>{t("rec.create")}</button>
        </form>
      )}
      <div className="card" style={{ overflowX: "auto" }}>
        {!items.length ? <div className="mute">{t("rec.none")}</div> : (
          <table>
            <thead><tr><th>{t("rec.name")}</th><th>{t("rec.customer")}</th><th>{t("rec.interval")}</th><th>{t("rec.next")}</th><th className="r">{t("rec.runs")}</th><th /></tr></thead>
            <tbody>
              {items.map((r) => {
                const lines = r.lines as unknown as { quantity: number; unitPriceCents: number; taxRateBp: number }[];
                const gross = lines.reduce((s, l) => s + Math.round(l.quantity * l.unitPriceCents * (1 + l.taxRateBp / 10000)), 0);
                return (
                  <tr key={r.id}>
                    <td>{r.name} <span className="mute small">({eur(gross)})</span>{!r.active && <> <b className="warn">{t("rec.paused")}</b></>}{r.lastError && <div className="warn small">{t("rec.error")}: {r.lastError}</div>}</td>
                    <td>{r.customer.name}</td><td>{t(`rec.${r.interval}` as Key)}</td><td>{r.active ? date(r.nextRunAt) : "–"}</td><td className="r">{r.runs}</td>
                    <td>{write && (
                      <div style={{ display: "flex", gap: 6 }}>
                        <form action={toggleRecurringAction}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="active" value={r.active ? "0" : "1"} /><button className="sec">{t(r.active ? "rec.pause" : "rec.resume")}</button></form>
                        <form action={deleteRecurringAction}><input type="hidden" name="id" value={r.id} /><button className="sec">{t("rec.delete")}</button></form>
                      </div>
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

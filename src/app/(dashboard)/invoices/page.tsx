import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { emailInvoiceAction, stornoAction, saveFxRateAction } from "@/app/actions";
import { FX_CURRENCIES } from "@/modules/fx/fx";
import { Badge, Notice, enc, getFmt } from "@/lib/ui";

export default async function Invoices({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const list = await tenantDb(ctx.tenantId).invoice.findMany({
    orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { corrections: { select: { id: true } } },
  });
  const canStorno = can(ctx, "invoices:storno");
  const rates = await tenantDb(ctx.tenantId).fxRate.findMany({ orderBy: { validOn: "desc" }, take: 60 });
  const latest = FX_CURRENCIES.map((c) => rates.find((r) => r.currency === c)).filter((r): r is NonNullable<typeof r> => !!r);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <h1>{t("inv.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <p className="mute small">{t("inv.note")}</p>
      <table>
        <thead><tr><th>{t("inv.col.number")}</th><th>{t("inv.col.kind")}</th><th>{t("inv.col.date")}</th><th>{t("inv.col.customer")}</th><th className="r">{t("inv.col.gross")}</th><th>{t("inv.col.format")}</th><th>{t("inv.col.files")}</th><th></th></tr></thead>
        <tbody>
          {list.map((i) => {
            const buyer = i.buyerSnapshot as { company?: string; name?: string; email?: string };
            const stornoed = i.corrections.length > 0;
            return (
              <tr key={i.id}>
                <td>{i.number}{i.correctsInvoiceId ? <div className="mute small">{t("inv.isStorno")}</div> : null}</td>
                <td><Badge v={i.kind} />{i.isAdvance && <> <span className="badge amber">{t("adv.badge")}</span></>}</td>
                <td>{date(i.issueDate)}</td>
                <td>{buyer.company || buyer.name}</td>
                <td className="r">{i.currency === "EUR" ? eur(i.grossCents) : <>{new Intl.NumberFormat("de-DE", { style: "currency", currency: i.currency }).format(i.grossCents / 100)}{i.grossCentsEur !== null && <div className="mute small">≈ {eur(i.grossCentsEur)}</div>}</>}</td>
                <td>{i.eInvoiceFormat === "NONE" ? <span className="mute">PDF</span> : i.eInvoiceFormat}</td>
                <td>
                  {i.pdfStorageKey && <a href={`/api/files?key=${enc(i.pdfStorageKey)}`}>PDF</a>}{" "}
                  {i.xmlStorageKey && <a href={`/api/files?key=${enc(i.xmlStorageKey)}`}>XML</a>}
                </td>
                <td>
                  {canStorno && i.kind === "INVOICE" && !stornoed && (
                    <form action={stornoAction} className="row">
                      <input type="hidden" name="invoiceId" value={i.id} />
                      <input name="reason" placeholder={t("inv.reason")} required style={{ width: 150 }} />
                      <button className="danger" type="submit">{t("inv.storno")}</button>
                    </form>
                  )}
                  {canStorno && (
                    <form action={emailInvoiceAction} className="row" style={{ marginTop: 6 }}>
                      <input type="hidden" name="invoiceId" value={i.id} />
                      <input name="to" type="email" placeholder={buyer.email ?? "E-Mail"} style={{ width: 150 }} />
                      <button className="sec" type="submit">{t("inv.email")}</button>
                    </form>
                  )}
                  {stornoed && <span className="mute small">{t("inv.stornoed")}</span>}
                </td>
              </tr>
            );
          })}
          {!list.length && <tr><td colSpan={8} className="mute">{t("inv.empty")}</td></tr>}
        </tbody>
      </table>
      <h2>{t("fx.title")}</h2>
      <div className="mute small">{t("fx.hint")}</div>
      {can(ctx, "invoices:issue") && (
        <form action={saveFxRateAction} className="card row">
          <div><label>{t("fx.currency")}</label><select name="currency">{FX_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
          <div><label>{t("fx.rate")}</label><input name="rate" type="number" step="0.00001" min="0.0001" required /></div>
          <div><label>{t("fx.date")}</label><input name="date" type="date" defaultValue={today} max={today} required /></div>
          <button>{t("fx.save")}</button>
        </form>
      )}
      {latest.length > 0 && (
        <div className="card"><div className="small mute">{t("fx.latest")}</div>
          <table><tbody>{latest.map((r) => <tr key={r.id}><td>{r.currency}</td><td className="r">{r.rate.toFixed(4)}</td><td>{date(r.validOn)}</td><td className="small mute">{r.source === "MANUAL" ? t("fx.sourceManual") : "ECB"}</td></tr>)}</tbody></table>
        </div>
      )}
    </>
  );
}

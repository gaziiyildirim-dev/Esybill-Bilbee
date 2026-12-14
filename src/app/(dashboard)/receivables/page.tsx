import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { assignPaymentAction, importBankAction, runDunningAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";
import { loadOpenInvoices } from "@/modules/payments/payment-service";

export default async function Receivables({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const write = can(ctx, "invoices:issue");
  const db = tenantDb(ctx.tenantId);
  const [open, unmatched, dunnings] = await Promise.all([
    loadOpenInvoices(ctx.tenantId),
    db.payment.findMany({ where: { matchStatus: "UNMATCHED" }, orderBy: { bookedAt: "desc" }, take: 50 }),
    db.dunning.findMany(),
  ]);
  const level = new Map<string, number>();
  for (const d of dunnings) level.set(d.invoiceId, Math.max(level.get(d.invoiceId) ?? 0, d.level));
  const now = Date.now();
  open.sort((a, b) => (a.dueDate?.getTime() ?? 0) - (b.dueDate?.getTime() ?? 0));

  return (
    <>
      <h1>{t("rc.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {write && (
        <form action={importBankAction} className="card" encType="multipart/form-data">
          <label>{t("rc.import")}</label>
          <p><input type="file" name="file" accept=".csv,.xml,.txt,.sta,.mt940,.940" required /> <button type="submit">{t("rc.importBtn")}</button></p>
          <div className="mute small">{t("rc.importHint")}</div>
        </form>
      )}
      <h2>{t("rc.open")}</h2>
      {write && <form action={runDunningAction}><button className="sec" type="submit">{t("rc.runDunning")}</button></form>}
      <table>
        <thead><tr><th>{t("rc.col.invoice")}</th><th>{t("ord.col.customer")}</th><th>{t("rc.col.due")}</th><th className="r">{t("rc.col.openAmt")}</th><th>{t("rc.col.dunning")}</th></tr></thead>
        <tbody>
          {open.map((o) => {
            const days = o.dueDate ? Math.floor((now - o.dueDate.getTime()) / 86400000) : 0;
            return (
              <tr key={o.id}><td>{o.number}</td><td>{o.buyerName}</td>
                <td>{date(o.dueDate)} {days > 0 && <span className="warn">· {t("rc.overdue", { n: days })}</span>}</td>
                <td className="r">{eur(o.openCents)}</td><td>{level.get(o.id) ?? "–"}</td></tr>
            );
          })}
          {!open.length && <tr><td colSpan={5} className="mute">{t("rc.emptyOpen")}</td></tr>}
        </tbody>
      </table>
      {unmatched.length > 0 && (
        <>
          <h2>{t("rc.unmatched")}</h2>
          <table>
            <tbody>
              {unmatched.map((p) => (
                <tr key={p.id}><td>{date(p.bookedAt)}</td><td>{p.payerName ?? "–"}</td><td>{p.reference}</td><td className="r">{eur(p.amountCents)}</td>
                  <td>{write && (
                    <form action={assignPaymentAction} className="row">
                      <input type="hidden" name="paymentId" value={p.id} />
                      <select name="invoiceId"><option value="">{t("rc.pickInvoice")}</option>{open.map((o) => <option key={o.id} value={o.id}>{o.number} · {eur(o.openCents)}</option>)}</select>
                      <button type="submit">{t("rc.assign")}</button>
                      <button className="sec" name="ignore" value="1" type="submit">{t("rc.ignore")}</button>
                    </form>
                  )}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

import { getContext } from "@/lib/auth";
import { getFmt } from "@/lib/ui";
import { loadCashflow } from "@/modules/cashflow/cashflow-service";

export default async function Cashflow() {
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const f = await loadCashflow(ctx.tenantId);
  return (
    <>
      <h1>{t("cf.title")}</h1>
      <div className="mute small" style={{ marginBottom: 12 }}>{t("cf.hint", { d: f.delayDays, p: f.poPaymentDays })}</div>
      {f.overdueCents > 0 && <div className="card warn">{t("cf.overdue", { amt: eur(f.overdueCents) })}</div>}
      <div className="card" style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th>{t("cf.week")}</th><th className="r">{t("cf.in")}</th><th className="r">{t("cf.out")}</th><th className="r">{t("cf.net")}</th><th className="r">{t("cf.cum")}</th></tr></thead>
          <tbody>
            {f.weeks.map((w) => (
              <tr key={w.start.toISOString()}>
                <td>{date(w.start)}</td><td className="r">{eur(w.inCents)}</td><td className="r">{eur(w.outCents)}</td>
                <td className="r">{eur(w.netCents)}</td><td className="r"><b className={w.cumulativeCents < 0 ? "warn" : undefined}>{eur(w.cumulativeCents)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(f.beyondInCents > 0 || f.beyondOutCents > 0) && <div className="mute small">{t("cf.beyond", { i: eur(f.beyondInCents), o: eur(f.beyondOutCents) })}</div>}
    </>
  );
}

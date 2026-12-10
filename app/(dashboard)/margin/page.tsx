import { requirePerm } from "@/lib/auth";
import { marginReport } from "@/modules/pricing/margin-service";
import { getFmt } from "@/lib/ui";

const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export default async function Margin({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const { t, eur } = await getFmt();
  const ctx = await requirePerm("invoices:read");
  const today = new Date();
  const to = isDay(sp.to) ? sp.to! : today.toISOString().slice(0, 10);
  const from = isDay(sp.from) ? sp.from! : new Date(today.getTime() - 29 * 86400000).toISOString().slice(0, 10);
  const r = await marginReport({ tenantId: ctx.tenantId, from: new Date(`${from}T00:00:00Z`), to: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000) });
  const T = r.totals;
  const pct = (v: number | null) => (v === null ? "–" : `${v.toFixed(1)} %`);
  return (
    <>
      <h1>{t("mg.title")}</h1>
      <div className="mute small">{t("mg.hint")}</div>
      <form method="get" className="card row">
        <div><label>{t("mg.from")}</label><input type="date" name="from" defaultValue={from} /></div>
        <div><label>{t("mg.to")}</label><input type="date" name="to" defaultValue={to} /></div>
        <button>{t("mg.show")}</button>
      </form>
      {!T.orders ? <div className="card mute">{t("mg.empty")}</div> : (
        <>
          <div className="card" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 12 }}>
            {([["mg.sum.orders", String(T.orders)], ["mg.sum.rev", eur(T.netRevenueCents)], ["mg.sum.margin", `${eur(T.itemMarginCents)} (${pct(T.marginPct)})`], ["mg.sum.ship", eur(T.shippingNetCents)], ["mg.sum.shipCost", eur(T.shippingCostCents)], ["mg.sum.fees", eur(T.channelFeesCents)], ["mg.sum.contrib", eur(T.contributionCents)]] as const).map(([k, v]) => (
              <div key={k}><div className="small mute">{t(k)}</div><b>{v}</b></div>
            ))}
          </div>
          {r.missingCost.length > 0 && <div className="notice">{t("mg.missing", { list: r.missingCost.slice(0, 20).join(", ") + (r.missingCost.length > 20 ? " …" : "") })}</div>}
          {r.truncated && <div className="notice">{t("mg.truncated")}</div>}
          <div className="card" style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{t("mg.col.sku")}</th><th className="r">{t("mg.col.qty")}</th><th className="r">{t("mg.col.rev")}</th><th className="r">{t("mg.col.cost")}</th><th className="r">{t("mg.col.margin")}</th><th className="r">{t("mg.col.pct")}</th></tr></thead>
              <tbody>
                {r.products.map((p) => (
                  <tr key={p.sku}><td>{p.sku} <span className="mute small">{p.name}</span></td><td className="r">{p.quantity}</td><td className="r">{eur(p.netRevenueCents)}</td><td className="r">{p.costCents === null ? "–" : eur(p.costCents)}</td><td className="r">{p.marginCents === null ? "–" : eur(p.marginCents)}</td><td className="r">{pct(p.marginPct)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

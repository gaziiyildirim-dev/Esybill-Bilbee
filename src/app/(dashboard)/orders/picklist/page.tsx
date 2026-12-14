import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { getFmt } from "@/lib/ui";
import { buildPickList } from "@/modules/orders/picklist";
import { PrintButton } from "./PrintButton";

export default async function PickList({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await getContext();
  const ids = ([] as string[]).concat(sp.id ?? []).slice(0, 300);
  const orders = ids.length
    ? await tenantDb(ctx.tenantId).order.findMany({ where: { id: { in: ids } }, include: { items: true }, orderBy: { placedAt: "asc" } })
    : [];
  const pl = buildPickList(orders.map((o) => ({ orderNumber: o.orderNumber, items: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity })) })));
  return (
    <>
      <h1>{t("pick.title")} <span className="mute small">({t("pick.orders")}: {orders.length} · {t("pick.total")}: {pl.totalQuantity})</span></h1>
      <PrintButton label={t("pick.print")} />
      <table>
        <thead><tr><th>{t("pr.col.sku")}</th><th>{t("pr.col.article")}</th><th className="r">{t("od.qty")}</th><th>{t("pick.orders")}</th></tr></thead>
        <tbody>
          {pl.lines.map((l) => (
            <tr key={l.sku + l.name}><td>{l.sku || "–"}</td><td>{l.name}</td><td className="r"><b>{l.quantity}</b></td><td className="small">{l.orders.join(", ")}</td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

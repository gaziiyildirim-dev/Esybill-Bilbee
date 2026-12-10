import { levelScopeWhere, warehouseAllowed } from "@/modules/core/scope";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import { createWarehouseAction, setDefaultWarehouseAction, transferStockAction } from "@/app/actions";

export default async function Warehouses({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await getContext();
  const db = tenantDb(ctx.tenantId);
  const [whs, levels] = await Promise.all([db.warehouse.findMany({ orderBy: { name: "asc" } }).then((l) => l.filter((w) => warehouseAllowed(ctx.whScope, w.id))), db.stockLevel.groupBy({ by: ["warehouseId"], where: levelScopeWhere(ctx.whScope), _sum: { onHand: true, reserved: true } })]);
  const sums = new Map(levels.map((l) => [l.warehouseId, l._sum]));
  const canWrite = can(ctx, "stock:write");
  return (
    <>
      <h1>{t("wh.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="mute small">{t("wh.hint")}</div>
      <table>
        <thead><tr><th>{t("wh.name")}</th><th className="r">{t("pr.col.stock")}</th><th className="r">{t("pr.col.reserved")}</th><th></th></tr></thead>
        <tbody>
          {whs.map((w) => (
            <tr key={w.id}>
              <td>{w.name} {w.isDefault && <b>★ {t("wh.default")}</b>}</td>
              <td className="r">{sums.get(w.id)?.onHand ?? 0}</td>
              <td className="r">{sums.get(w.id)?.reserved ?? 0}</td>
              <td>{canWrite && !w.isDefault && <form action={setDefaultWarehouseAction}><input type="hidden" name="id" value={w.id} /><button className="sec">{t("wh.makeDefault")}</button></form>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canWrite && (
        <>
          <h2>{t("wh.new")}</h2>
          <form action={createWarehouseAction} className="card row"><input name="name" placeholder={t("wh.name")} maxLength={60} required /><button type="submit">{t("bd.add")}</button></form>
          {whs.length > 1 && (
            <>
              <h2>{t("wh.transfer")}</h2>
              <form action={transferStockAction} className="card row">
                <div><label>SKU</label><input name="sku" required /></div>
                <div><label>{t("wh.from")}</label><select name="fromId">{whs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
                <div><label>{t("wh.to")}</label><select name="toId" defaultValue={whs[1]!.id}>{whs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
                <div><label>{t("od.qty")}</label><input name="qty" type="number" min={1} defaultValue={1} required /></div>
                <button type="submit">{t("wh.doTransfer")}</button>
              </form>
            </>
          )}
        </>
      )}
    </>
  );
}

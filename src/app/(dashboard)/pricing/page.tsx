import { requirePerm } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { deletePriceGroupAction, removeTierAction, savePriceGroupAction, setTierAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";

export default async function Pricing({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur } = await getFmt();
  const ctx = await requirePerm("stock:read");
  const write = can(ctx, "stock:write");
  const db = tenantDb(ctx.tenantId);
  const [groups, tiers] = await Promise.all([
    db.priceGroup.findMany({ orderBy: { name: "asc" }, take: 50, include: { _count: { select: { customers: true } } } }),
    db.priceTier.findMany({ take: 500, include: { product: { select: { sku: true, name: true } }, group: { select: { name: true } } }, orderBy: { minQty: "asc" } }),
  ]);
  return (
    <>
      <h1>{t("pg.title")}</h1>
      <div className="mute small">{t("pg.hint")}</div>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {write && (
        <form action={savePriceGroupAction} className="card row">
          <div><label>{t("pg.name")}</label><input name="name" required minLength={2} maxLength={60} /></div>
          <div><label>{t("pg.discount")}</label><input name="discount" type="number" step="0.1" min={0} max={90} defaultValue={0} /></div>
          <button>{t("pg.save")}</button>
        </form>
      )}
      <div className="card" style={{ overflowX: "auto" }}>
        {!groups.length ? <div className="mute">{t("pg.empty")}</div> : (
          <table><tbody>
            {groups.map((g) => (
              <tr key={g.id}>
                <td>{g.name}</td><td className="r">{(g.discountBp / 100).toFixed(1)} %</td><td className="small mute">{g._count.customers}</td>
                <td>{write && <form action={deletePriceGroupAction}><input type="hidden" name="id" value={g.id} /><button className="sec">{t("pg.delete")}</button></form>}</td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
      {write && groups.length > 0 && (
        <>
          <h2>{t("pg.tierTitle")}</h2>
          <form action={setTierAction} className="card row">
            <div><label>{t("pg.group")}</label><select name="groupId">{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
            <div><label>{t("pg.sku")}</label><input name="sku" required maxLength={80} /></div>
            <div><label>{t("pg.minQty")}</label><input name="minQty" type="number" min={1} defaultValue={1} /></div>
            <div><label>{t("pg.price")}</label><input name="price" required inputMode="decimal" /></div>
            <button>{t("pg.tierSave")}</button>
          </form>
        </>
      )}
      {tiers.length > 0 && (
        <div className="card" style={{ overflowX: "auto" }}>
          <table><tbody>
            {tiers.map((x) => (
              <tr key={x.id}>
                <td>{x.group.name}</td><td>{x.product.sku} <span className="mute small">{x.product.name}</span></td><td className="r">≥ {x.minQty}</td><td className="r">{eur(x.priceCents)}</td>
                <td>{write && <form action={removeTierAction}><input type="hidden" name="id" value={x.id} /><button className="sec">{t("pg.delete")}</button></form>}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
    </>
  );
}

import { levelScopeWhere, warehouseAllowed } from "@/modules/core/scope";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { createProduct, receiveStock, setCostAction, clearVariantAction, removeBundleAction, saveBundleAction, saveVariantAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";

export default async function Products({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur } = await getFmt();
  const ctx = await getContext();
  const db = tenantDb(ctx.tenantId);
  const [products, levels, whs] = await Promise.all([db.product.findMany({ orderBy: { sku: "asc" }, take: 500, include: { bundleParts: { include: { component: { select: { sku: true } } } } } }), db.stockLevel.findMany({ where: levelScopeWhere(ctx.whScope), take: 2000 }), db.warehouse.findMany({ orderBy: { name: "asc" } }).then((l) => l.filter((w) => warehouseAllowed(ctx.whScope, w.id)))]);
  const stock = new Map<string, { onHand: number; reserved: number }>();
  for (const l of levels) {
    const s = stock.get(l.productId) ?? { onHand: 0, reserved: 0 };
    s.onHand += l.onHand; s.reserved += l.reserved;
    stock.set(l.productId, s);
  }
  const canWrite = can(ctx, "stock:write");

  return (
    <>
      <h1>{t("pr.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <table>
        <thead><tr><th>{t("pr.col.sku")}</th><th>{t("pr.col.article")}</th><th className="r">{t("pr.col.price")}</th><th className="r">{t("pr.col.cost")}</th><th className="r">{t("pr.col.stock")}</th><th className="r">{t("pr.col.reserved")}</th><th className="r">{t("pr.col.available")}</th><th className="r">{t("pr.col.min")}</th><th>{t("pr.col.customs")}</th><th></th></tr></thead>
        <tbody>
          {products.map((p) => {
            const s = stock.get(p.id) ?? { onHand: 0, reserved: 0 };
            const avail = s.onHand - s.reserved;
            return (
              <tr key={p.id}>
                <td>{p.sku}</td><td>{p.name}{p.variantLabel && (
                  <div className="small mute">↳ {p.variantLabel} {canWrite && <form action={clearVariantAction} style={{ display: "inline" }}><input type="hidden" name="id" value={p.id} /><button className="sec" title={t("vr.remove")}>×</button></form>}</div>)}{p.bundleParts.length > 0 && (
                  <div className="small mute">{p.bundleParts.map((b) => (
                    <span key={b.id}>{b.quantity}× {b.component.sku} {canWrite && <form action={removeBundleAction} style={{ display: "inline" }}><input type="hidden" name="id" value={b.id} /><button className="sec" title={t("bd.remove")}>×</button></form>} </span>
                  ))}</div>)}</td><td className="r">{eur(p.priceCents)}</td>
                <td className="r">{canWrite ? <form action={setCostAction} className="row" style={{ justifyContent: "flex-end" }}><input type="hidden" name="sku" value={p.sku} /><input name="cost" inputMode="decimal" defaultValue={p.costCents === null ? "" : (p.costCents / 100).toFixed(2)} style={{ width: 80 }} aria-label={t("pr.col.cost")} /><button className="sec">✓</button></form> : p.costCents === null ? "–" : eur(p.costCents)}</td>
                <td className="r">{s.onHand}</td><td className="r">{s.reserved}</td>
                <td className="r" style={{ color: avail < 0 ? "var(--red)" : undefined, fontWeight: avail < 0 ? 700 : undefined }}>{avail}</td>
                <td className="r" style={{ color: p.minStock > 0 && avail <= p.minStock ? "var(--amber)" : undefined }}>{p.minStock || <span className="mute">–</span>}</td>
                <td className="small">{p.hsCode ? `${p.hsCode} / ${p.originCountry ?? "?"}` : <span className="mute">–</span>}</td>
                <td>{canWrite && (
                  <form action={receiveStock} className="row"><input type="hidden" name="productId" value={p.id} />
                    {(whs.length > 1 || ctx.whScope) && <select name="warehouseId" defaultValue={whs.find((w) => w.isDefault)?.id}>{whs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}
                    <input name="qty" type="number" min={1} placeholder={t("pr.qtyPh")} style={{ width: 90 }} required /><button className="sec">{t("pr.receive")}</button></form>
                )}</td>
              </tr>
            );
          })}
          {!products.length && <tr><td colSpan={9} className="mute">{t("pr.empty")}</td></tr>}
        </tbody>
      </table>
      {canWrite && (
        <>
          <h2>{t("vr.title")}</h2>
      <div className="mute small">{t("vr.hint")}</div>
      {canWrite && (
        <form action={saveVariantAction} className="card row">
          <div><label>{t("vr.variantSku")}</label><input name="variantSku" required /></div>
          <div><label>{t("vr.parentSku")}</label><input name="parentSku" required /></div>
          <div><label>{t("vr.label")}</label><input name="label" placeholder="Rot / L" required /></div>
          <button type="submit">{t("bd.add")}</button>
        </form>
      )}
      <h2>{t("bd.title")}</h2>
      <div className="mute small">{t("bd.hint")}</div>
      {canWrite && (
        <form action={saveBundleAction} className="card row">
          <div><label>{t("bd.bundleSku")}</label><input name="bundleSku" required /></div>
          <div><label>{t("bd.componentSku")}</label><input name="componentSku" required /></div>
          <div><label>{t("bd.qty")}</label><input name="quantity" type="number" min={1} defaultValue={1} required /></div>
          <button type="submit">{t("bd.add")}</button>
        </form>
      )}
      <h2>{t("pr.create")}</h2>
          <form action={createProduct} className="card">
            <div className="grid2">
              <div><label>{t("pr.f.sku")}</label><input name="sku" required /></div>
              <div><label>{t("pr.f.name")}</label><input name="name" required /></div>
              <div><label>{t("pr.f.price")}</label><input name="price" placeholder="19,99" /></div>
              <div><label>{t("pr.f.qty")}</label><input name="qty" type="number" min={0} defaultValue={0} /></div>
              <div><label>{t("pr.f.min")}</label><input name="minStock" type="number" min={0} />
          <label>{t("pr.f.weight")}</label><input name="weight" type="number" min={1} /></div>
              <div><label>{t("pr.f.ean")}</label><input name="ean" /></div>
              <div><label>{t("pr.f.hs")}</label><input name="hsCode" /></div>
              <div><label>{t("pr.f.origin")}</label><input name="origin" maxLength={2} /></div>
            </div>
            <p><button type="submit">{t("pr.add")}</button></p>
          </form>
        </>
      )}
    </>
  );
}

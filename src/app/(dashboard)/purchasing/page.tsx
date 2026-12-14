import { getContext } from "@/lib/auth";
import { prismaBase } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import { loadSuggestions } from "@/modules/purchasing/purchasing-service";
import { sendPoAction, cancelPoAction, draftPurchasesAction, orderPoAction, receivePoAction, saveSupplierAction, setSupplierPriceAction } from "@/app/actions";
import type { Key } from "@/i18n/dict/de";

export default async function Purchasing({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const write = can(ctx, "stock:write");
  const [sug, pos, suppliers] = await Promise.all([
    loadSuggestions(ctx.tenantId),
    prismaBase.purchaseOrder.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: "desc" }, take: 30, include: { items: true, supplier: true } }),
    prismaBase.supplier.findMany({ where: { tenantId: ctx.tenantId, active: true }, orderBy: { name: "asc" }, take: 200 }),
  ]);
  const pids = [...new Set(pos.flatMap((p) => p.items.map((i) => i.productId)))];
  const prods = pids.length ? await prismaBase.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: pids } }, select: { id: true, sku: true, name: true } }) : [];
  const pname = new Map(prods.map((p) => [p.id, `${p.sku} · ${p.name}`]));
  return (
    <>
      <h1>{t("pu.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="mute small" style={{ marginBottom: 12 }}>{t("pu.hint")}</div>

      <h2>{t("pu.sug.title")}</h2>
      {sug.length === 0 ? <div className="card">{t("pu.sug.none")}</div> : (
        <div className="card" style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>{t("pu.col.sku")}</th><th>{t("pu.col.avail")}</th><th>{t("pu.col.incoming")}</th><th>{t("pu.col.rate")}</th><th>{t("pu.col.urgency")}</th><th>{t("pu.col.qty")}</th><th>{t("pu.col.supplier")}</th><th>{t("pu.col.price")}</th></tr></thead>
            <tbody>
              {sug.map((s) => (
                <tr key={s.productId}>
                  <td>{s.sku}<div className="mute small">{s.name}</div></td>
                  <td>{s.available}</td><td>{s.incoming}</td><td>{s.dailyRate.toFixed(1)}</td>
                  <td>{t(`pu.urg.${s.urgency === "critical" ? "critical" : "soon"}` as Key)}</td>
                  <td><b>{s.qty}</b></td>
                  <td>{s.supplier ?? <span className="mute">{t("pu.noSupplier")}</span>}</td>
                  <td>{s.unitCents != null ? eur(s.unitCents) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {write && <form action={draftPurchasesAction} style={{ marginTop: 10 }}><button>{t("pu.createDrafts")}</button></form>}
        </div>
      )}

      <h2>{t("pu.po.title")}</h2>
      {pos.length === 0 ? <div className="card">{t("pu.po.none")}</div> : pos.map((po) => (
        <div key={po.id} className="card">
          <div><b>{po.number}</b> · {po.supplier.name} · {t(`pu.status.${po.status}` as Key)} <span className="mute small">{date(po.createdAt)}</span></div>
          {write && (po.status === "ORDERED" || po.status === "PARTIAL") ? (
            <form action={receivePoAction}>
              <input type="hidden" name="id" value={po.id} />
              {po.items.map((i) => (
                <div key={i.id} className="small" style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}>
                  <span style={{ flex: 1 }}>{pname.get(i.productId)} · {i.receivedQty}/{i.quantity} · {eur(i.unitCents)}</span>
                  <input name={`q_${i.id}`} type="number" min={0} max={i.quantity - i.receivedQty} defaultValue={i.quantity - i.receivedQty} style={{ width: 90 }} aria-label={t("pu.open")} />
                </div>
              ))}
              <button>{t("pu.receive")}</button>
            </form>
          ) : po.items.map((i) => <div key={i.id} className="small">{pname.get(i.productId)} · {i.receivedQty}/{i.quantity} · {eur(i.unitCents)}</div>)}
          {write && (po.status === "DRAFT" || po.status === "ORDERED") && (
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              {po.status === "DRAFT" && <form action={orderPoAction}><input type="hidden" name="id" value={po.id} /><button>{t("pu.order")}</button></form>}
              {po.supplier.email && <form action={sendPoAction}><input type="hidden" name="id" value={po.id} /><button className="sec">{t(po.status === "DRAFT" ? "pu.send" : "pu.resend")}</button></form>}
              <form action={cancelPoAction}><input type="hidden" name="id" value={po.id} /><button className="sec">{t("pu.cancel")}</button></form>
            </div>
          )}
        </div>
      ))}

      <h2>{t("pu.sup.title")}</h2>
      <div className="card">
        {suppliers.map((s) => <div key={s.id} className="small">{s.name}{s.email ? ` · ${s.email}` : ""} · {s.leadTimeDays} d</div>)}
        {write && (
          <>
            <form action={saveSupplierAction} style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
              <input name="name" placeholder={t("pu.sup.name")} required maxLength={120} />
              <input name="email" type="email" placeholder={t("pu.sup.email")} />
              <input name="leadTimeDays" type="number" min={0} max={365} defaultValue={7} style={{ width: 120 }} aria-label={t("pu.sup.lead")} title={t("pu.sup.lead")} />
              <button>{t("pu.sup.add")}</button>
            </form>
            {suppliers.length > 0 && (
              <form action={setSupplierPriceAction} style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                <select name="supplierId" aria-label={t("pu.col.supplier")}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                <input name="sku" placeholder="SKU" required />
                <input name="price" placeholder={t("pu.price.price")} required inputMode="decimal" />
                <input name="moq" type="number" min={1} defaultValue={1} style={{ width: 100 }} title={t("pu.price.moq")} aria-label={t("pu.price.moq")} />
                <button>{t("pu.price.save")}</button>
              </form>
            )}
          </>
        )}
      </div>
    </>
  );
}

import { requirePerm } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { createManualOrderAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";

export default async function NewOrder({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await requirePerm("orders:write");
  const db = tenantDb(ctx.tenantId);
  const [customers, products] = await Promise.all([
    db.customer.findMany({ orderBy: { name: "asc" }, take: 500, select: { id: true, name: true, company: true } }),
    db.product.findMany({ where: { active: true }, orderBy: { sku: "asc" }, take: 1000, select: { sku: true, name: true } }),
  ]);
  return (
    <>
      <h1>{t("mo.title")}</h1>
      <div className="mute small">{t("mo.hint")}</div>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {!customers.length ? <div className="card mute">{t("mo.noCustomers")}</div> : (
        <form action={createManualOrderAction} className="card">
          <label>{t("mo.customer")}</label>
          <select name="customerId" required>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.company ? ` – ${c.company}` : ""}</option>)}</select>
          <datalist id="skus">{products.map((p) => <option key={p.sku} value={p.sku}>{p.name}</option>)}</datalist>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "3fr 1fr", gap: 8, marginTop: 8 }}>
              <input name={`s${i}`} list="skus" placeholder={t("mo.sku")} required={i === 0} maxLength={80} />
              <input name={`q${i}`} type="number" min={1} max={100000} defaultValue={1} aria-label={t("mo.qty")} />
            </div>
          ))}
          <div className="row" style={{ marginTop: 8 }}>
            <div><label>{t("mo.shipping")}</label><input name="shipping" inputMode="decimal" defaultValue="0" /></div>
            <label className="small"><input type="checkbox" name="paid" /> {t("mo.paid")}</label>
          </div>
          <div style={{ marginTop: 8 }}><button>{t("mo.create")}</button></div>
        </form>
      )}
    </>
  );
}

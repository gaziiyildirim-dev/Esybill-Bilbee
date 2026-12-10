import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { Notice, getFmt } from "@/lib/ui";
import { importCustomersAction, assignCustomerGroupAction } from "@/app/actions";
import { can } from "@/modules/core/rbac";

export default async function Customers({ searchParams }: { searchParams: Promise<{ q?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await getContext();
  const q = (sp.q ?? "").trim().slice(0, 80);
  const groups = await tenantDb(ctx.tenantId).priceGroup.findMany({ orderBy: { name: "asc" }, take: 50, select: { id: true, name: true } });
  const canGroup = can(ctx, "orders:write") && groups.length > 0;
  const list = await tenantDb(ctx.tenantId).customer.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { company: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {},
    orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { orders: true } } },
  });
  return (
    <>
      <h1>{t("cu.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form action={importCustomersAction} className="card row">
        <input type="file" name="file" accept=".csv,text/csv" required />
        <button type="submit">{t("cu.import")}</button>
        <span className="mute small">{t("cu.importHint")}</span>
      </form>
      <form method="get" className="row" style={{ marginBottom: 12 }}>
        <input name="q" defaultValue={q} placeholder={t("cu.search")} style={{ width: 280 }} />
        <button className="sec" type="submit">{t("ord.filter")}</button>
        <a href={`/api/export/customers${q ? `?q=${encodeURIComponent(q)}` : ""}`}>{t("cu.export")}</a>
      </form>
      <table>
        <thead><tr><th>{t("cu.col.name")}</th><th>{t("cu.col.company")}</th><th>{t("cu.col.email")}</th><th>{t("cu.col.city")}</th><th className="r">{t("cu.col.orders")}</th>{groups.length > 0 && <th>{t("pg.customerGroup")}</th>}</tr></thead>
        <tbody>
          {list.map((c) => {
            const a = c.billingAddress as { city?: string; country?: string };
            return <tr key={c.id}><td>{c.name}</td><td>{c.company ?? "–"}</td><td>{c.email ?? "–"}</td><td>{a.city ?? ""} {a.country ?? ""}</td><td className="r">{c._count.orders}</td>{groups.length > 0 && <td>{canGroup ? <form action={assignCustomerGroupAction} className="row"><input type="hidden" name="customerId" value={c.id} /><select name="groupId" defaultValue={c.priceGroupId ?? ""}><option value="">{t("pg.noGroup")}</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select><button className="sec">✓</button></form> : groups.find((g) => g.id === c.priceGroupId)?.name ?? "–"}</td>}</tr>;
          })}
          {!list.length && <tr><td colSpan={6} className="mute">{t("cu.empty")}</td></tr>}
        </tbody>
      </table>
    </>
  );
}

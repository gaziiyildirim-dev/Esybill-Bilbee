import Link from "next/link";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { shipAndInvoice } from "@/app/actions";
import { Badge, Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";

export default async function Orders({ searchParams }: { searchParams: Promise<{ cs?: string; tag?: string; status?: string; q?: string; st?: string; ch?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const db = tenantDb(ctx.tenantId);
  const open = sp.status === "open";
  const tag = (sp.tag ?? "").trim().slice(0, 30);
  const q = (sp.q ?? "").trim().slice(0, 80);
  const STATUSES = ["NEW", "CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"] as const;
  const st = STATUSES.find((x) => x === sp.st);
  const CH = ["SHOPIFY", "AMAZON", "WOOCOMMERCE", "EBAY", "SHOPWARE", "KAUFLAND", "OTTO", "ETSY", "MANUAL"] as const;
  const ch = CH.find((x) => x === sp.ch);
  const statuses = await db.customStatus.findMany({ orderBy: { name: "asc" }, take: 20 });
  const cs = statuses.find((x) => x.id === sp.cs);
  const orders = await db.order.findMany({
    where: {
      ...(cs ? { customStatusId: cs.id } : {}),
      ...(open ? { status: { in: ["NEW", "CONFIRMED", "PACKED"] } } : st ? { status: st } : {}),
      ...(tag ? { tags: { has: tag } } : {}),
      ...(ch ? { channel: { type: ch } } : {}),
      ...(q ? { OR: [{ orderNumber: { contains: q, mode: "insensitive" } }, { customer: { name: { contains: q, mode: "insensitive" } } }, { tags: { has: q } }] } : {}),
    },
    orderBy: { placedAt: "desc" },
    take: 100,
    include: { customStatus: { select: { name: true, color: true } }, customer: { select: { name: true } }, invoices: { select: { kind: true, number: true } }, shipments: { select: { trackingNumber: true } } },
  });
  const canAct = can(ctx, "invoices:issue") && can(ctx, "shipping:write");

  return (
    <>
      <h1>{t("ord.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="row" style={{ marginBottom: 12 }}>
        {can(ctx, "orders:write") && <Link className="btn" href="/orders/new">{t("mo.new")}</Link>}
        <Link className={open ? "btn" : "btn sec"} href="/orders?status=open">{t("ord.open")}</Link>
        <Link className={!open ? "btn" : "btn sec"} href="/orders">{t("ord.all")}</Link>
      </div>
      {tag && <div className="notice info">#{tag} · <Link href="/orders">{t("ord.clearTag")}</Link></div>}
      <form method="get" className="row" style={{ marginBottom: 12 }}>
        <input name="q" defaultValue={q} placeholder={t("ord.search")} style={{ width: 240 }} />
        <select name="st" defaultValue={st ?? ""}><option value="">{t("ord.anyStatus")}</option>{STATUSES.map((x) => <option key={x} value={x}>{t(`st.${x}` as Key)}</option>)}</select>
        <select name="ch" defaultValue={ch ?? ""}><option value="">{t("ord.anyChannel")}</option>{CH.map((x) => <option key={x} value={x}>{x}</option>)}</select>
        {statuses.length > 0 && <select name="cs" defaultValue={cs?.id ?? ""}><option value="">{t("ord.csAll")}</option>{statuses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
        <button className="sec" type="submit">{t("ord.filter")}</button>
      </form>
      <form action={shipAndInvoice}>
        {canAct && (
          <div style={{ margin: "0 0 12px" }}>
            <button type="submit">{t("ord.bulk")}</button>{" "}
            <button className="sec" type="submit" formAction="/orders/picklist" formMethod="get">{t("ord.picklist")}</button>
            <span className="mute small"> – {t("ord.bulkHint")}</span>
          </div>
        )}
        <table>
          <thead>
            <tr><th></th><th>{t("ord.col.order")}</th><th>{t("ord.col.date")}</th><th>{t("ord.col.customer")}</th><th className="r">{t("ord.col.amount")}</th><th>{t("ord.col.status")}</th><th>{t("ord.col.invoice")}</th><th>{t("ord.col.shipment")}</th></tr>
          </thead>
          <tbody>
            {orders.map((o) => {
              const inv = o.invoices.filter((i) => i.kind === "INVOICE");
              const ship = (o.shippingAddress as { country?: string }).country ?? "";
              return (
                <tr key={o.id}>
                  <td>{canAct && o.status !== "SHIPPED" && o.status !== "DELIVERED" ? <input type="checkbox" name="id" value={o.id} /> : null}</td>
                  <td><Link href={`/orders/${o.id}`}>{o.orderNumber}</Link>{o.tags.length ? <div className="mute small">{o.tags.map((x) => <Link key={x} href={`/orders?tag=${encodeURIComponent(x)}`} style={{ marginRight: 6 }}>#{x}</Link>)}</div> : null}</td>
                  <td>{date(o.placedAt)}</td>
                  <td>{o.customer?.name ?? "–"} <span className="mute small">{ship}</span></td>
                  <td className="r">{eur(o.totalCents)}</td>
                  <td><Badge v={o.status} />{o.customStatus && <> <span className={`badge ${o.customStatus.color}`}>{o.customStatus.name}</span></>}</td>
                  <td>{inv.length ? inv.map((i) => i.number).join(", ") : <span className="mute">–</span>}</td>
                  <td>{o.shipments.map((s) => s.trackingNumber).filter(Boolean).join(", ") || <span className="mute">–</span>}</td>
                </tr>
              );
            })}
            {!orders.length && <tr><td colSpan={8} className="mute">{t("ord.empty")}</td></tr>}
          </tbody>
        </table>
      </form>
    </>
  );
}

import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { Notice, getFmt } from "@/lib/ui";
import { markPackedAction } from "@/app/actions";
import { PackStation } from "./PackStation";

export default async function Pack({ searchParams }: { searchParams: Promise<{ order?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await getContext();
  const db = tenantDb(ctx.tenantId);
  const q = (sp.order ?? "").trim().slice(0, 60);
  const order = q ? await db.order.findFirst({ where: { OR: [{ orderNumber: q }, { id: q }] }, include: { items: { include: { product: { select: { ean: true } } } } } }) : null;
  return (
    <>
      <h1>{t("pack.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form method="get" className="row" style={{ marginBottom: 16 }}>
        <input name="order" defaultValue={q} placeholder={t("pack.orderNo")} autoFocus={!order} style={{ fontSize: 18, width: 280 }} />
        <button type="submit">{t("pack.open")}</button>
      </form>
      {q && !order && <Notice msg={t("err.not_found")} kind="error" />}
      {order && (order.status === "SHIPPED" || order.status === "DELIVERED") && <Notice msg={t("err.order_shipped")} kind="error" />}
      {order && order.status !== "SHIPPED" && order.status !== "DELIVERED" && (
        <>
          <h2>{order.orderNumber}</h2>
          <PackStation
            key={order.id} orderId={order.id} action={markPackedAction}
            items={order.items.map((i) => ({ sku: i.sku, ean: i.product?.ean, name: i.name, quantity: i.quantity }))}
            labels={{ scan: t("pack.scan"), unknown: t("pack.unknown"), extra: t("pack.extra"), done: t("pack.done"), confirm: t("pack.confirm"), qty: t("od.qty") }}
          />
        </>
      )}
    </>
  );
}

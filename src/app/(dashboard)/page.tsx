import Link from "next/link";
import { getContext } from "@/lib/auth";
import { tenantDb, prismaBase } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";

export default async function Overview({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur } = await getFmt();
  const ctx = await getContext();
  const db = tenantDb(ctx.tenantId);
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const full = can(ctx, "orders:read");

  const [toShip, shipped7, review, invoices, negative, lowStock] = await Promise.all([
    full ? db.order.count({ where: { status: { in: ["NEW", "CONFIRMED", "PACKED"] } } }) : 0,
    full ? db.order.count({ where: { status: "SHIPPED", createdAt: { gte: new Date(Date.now() - 7 * 86400000) } } }) : 0,
    can(ctx, "inbound:read") ? db.inboundDocument.count({ where: { status: "NEEDS_REVIEW" } }) : 0,
    can(ctx, "invoices:read") ? Promise.all([db.invoice.aggregate({ where: { kind: "INVOICE", currency: "EUR", issueDate: { gte: monthStart } }, _sum: { grossCents: true }, _count: true }), db.invoice.aggregate({ where: { kind: "INVOICE", currency: { not: "EUR" }, issueDate: { gte: monthStart } }, _sum: { grossCentsEur: true }, _count: true })]).then(([a, b]) => ({ _sum: { grossCents: (a._sum.grossCents ?? 0) + (b._sum.grossCentsEur ?? 0) }, _count: a._count + b._count })) : null,
    full ? prismaBase.$queryRaw<{ c: bigint }[]>`SELECT COUNT(*)::bigint AS c FROM "StockLevel" WHERE "tenantId" = ${ctx.tenantId} AND "onHand" - "reserved" < 0` : [{ c: 0n }],
    full ? prismaBase.$queryRaw<{ c: bigint }[]>`SELECT COUNT(*)::bigint AS c FROM (
      SELECT p.id FROM "Product" p JOIN "StockLevel" s ON s."productId" = p.id
      WHERE p."tenantId" = ${ctx.tenantId} AND p."minStock" > 0 AND p."active"
      GROUP BY p.id, p."minStock" HAVING SUM(s."onHand" - s."reserved") <= p."minStock") x` : [{ c: 0n }],
  ]);

  let steps: { key: string; href: string; done: boolean }[] = [];
  if (can(ctx, "team:manage")) {
    const [tenant, channels, carriers, products, invs] = await Promise.all([
      prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId }, select: { vatId: true, taxNumber: true, address: true, iban: true } }),
      db.channel.count(), db.carrierAccount.count(), db.product.count(), db.invoice.count(),
    ]);
    const addr = (tenant.address ?? {}) as { line1?: string };
    steps = [
      { key: "company", href: "/settings", done: !!((tenant.vatId || tenant.taxNumber) && addr.line1 && tenant.iban) },
      { key: "shop", href: "/settings", done: channels > 0 },
      { key: "carrier", href: "/settings", done: carriers > 0 },
      { key: "products", href: "/products", done: products > 0 },
      { key: "invoice", href: "/orders", done: invs > 0 },
    ];
  }
  const doneN = steps.filter((x) => x.done).length;

  return (
    <>
      <h1>{t("ov.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {steps.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <b>{t("setup.title")}</b> <span className="mute small">— {doneN === steps.length ? t("setup.allDone") : t("setup.progress", { done: doneN, total: steps.length })}</span>
          <div style={{ height: 6, background: "var(--line)", borderRadius: 3, margin: "8px 0 10px" }}>
            <div style={{ height: 6, width: `${(doneN / steps.length) * 100}%`, background: "var(--green)", borderRadius: 3 }} />
          </div>
          {doneN < steps.length && steps.map((x) => (
            <div key={x.key} style={{ display: "flex", gap: 10, alignItems: "center", padding: "6px 0", opacity: x.done ? 0.5 : 1 }}>
              <span>{x.done ? "✅" : "⬜"}</span>
              <div style={{ flex: 1 }}>
                <div>{t(`setup.${x.key}` as Key)}</div>
                <div className="mute small">{t(`setup.${x.key}.d` as Key)}</div>
              </div>
              {!x.done && <Link className="btn" href={x.href}>{t("setup.go")}</Link>}
            </div>
          ))}
        </div>
      )}
      <div className="cards">
        {full && <Link href="/orders?status=open" className="card"><div className="n">{toShip}</div><div className="l">{t("ov.toShip")}</div></Link>}
        {full && <div className="card"><div className="n">{shipped7}</div><div className="l">{t("ov.shipped7")}</div></div>}
        {invoices && <Link href="/invoices" className="card"><div className="n">{eur(invoices._sum.grossCents ?? 0)}</div><div className="l">{t("ov.invoicesMonth", { n: invoices._count })}</div></Link>}
        {can(ctx, "inbound:read") && <Link href="/inbound" className="card"><div className="n">{review}</div><div className="l">{t("ov.review")}</div></Link>}
        {full && <Link href="/products" className="card"><div className="n" style={{ color: Number(negative[0]?.c ?? 0) > 0 ? "var(--red)" : undefined }}>{String(negative[0]?.c ?? 0)}</div><div className="l">{t("ov.negStock")}</div></Link>}
        {full && Number(lowStock[0]?.c ?? 0) > 0 && <Link href="/products" className="card"><div className="n" style={{ color: "var(--amber)" }}>{String(lowStock[0]?.c ?? 0)}</div><div className="l">{t("ov.lowStock")}</div></Link>}
      </div>
    </>
  );
}

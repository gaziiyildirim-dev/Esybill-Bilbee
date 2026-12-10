import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePerm } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { warehouseAllowed } from "@/modules/core/scope";
import { applyCountAction, cancelCountAction, saveCountsAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";

export default async function CountDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; err?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await requirePerm("stock:read");
  const db = tenantDb(ctx.tenantId);
  const c = await db.stockCount.findFirst({ where: { id } });
  if (!c || !warehouseAllowed(ctx.whScope, c.warehouseId)) notFound();
  const [lines, levels] = await Promise.all([
    db.stockCountLine.findMany({ where: { countId: c.id }, take: 2000 }),
    db.stockLevel.findMany({ where: { warehouseId: c.warehouseId }, take: 10000 }),
  ]);
  const products = await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, sku: true, name: true }, take: 2000 });
  const pm = new Map(products.map((p) => [p.id, p]));
  const now = new Map(levels.map((l) => [l.productId, l.onHand]));
  const rows = lines.map((l) => ({ ...l, sku: pm.get(l.productId)?.sku ?? "?", name: pm.get(l.productId)?.name ?? "" })).sort((a, b) => a.sku.localeCompare(b.sku));
  const open = c.status === "OPEN" && can(ctx, "stock:write");
  return (
    <>
      <p><Link href="/inventory">{t("inv.back")}</Link></p>
      <h1>{t("inv.title")} · {t(`inv.status.${c.status}` as Key)}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form action={saveCountsAction}>
        <input type="hidden" name="countId" value={c.id} />
        <div className="card" style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>{t("inv.sku")}</th><th className="r">{t("inv.expected")}</th><th className="r">{t("inv.counted")}</th><th className="r">{t("inv.diff")}</th></tr></thead>
            <tbody>
              {rows.map((l) => {
                const cur = now.get(l.productId) ?? 0;
                const diff = l.counted === null ? null : l.counted - cur;
                return (
                  <tr key={l.id}>
                    <td>{l.sku} <span className="mute small">{l.name}</span>{cur !== l.expected && <div className="small" style={{ color: "var(--amber)" }}>{t("inv.drift", { now: cur })}</div>}</td>
                    <td className="r">{l.expected}</td>
                    <td className="r">{open ? <input name={`c:${l.productId}`} type="number" min={0} max={1000000} defaultValue={l.counted ?? ""} style={{ width: 90 }} /> : (l.counted ?? "–")}</td>
                    <td className="r" style={{ color: diff ? (diff < 0 ? "var(--red)" : "var(--green)") : undefined }}>{diff === null ? "–" : diff > 0 ? `+${diff}` : diff}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {open && (
          <div className="row">
            <button className="sec">{t("inv.save")}</button>
            <button formAction={applyCountAction}>{t("inv.apply")}</button>
            <button className="sec" formAction={cancelCountAction}>{t("inv.cancel")}</button>
            <span className="mute small">{t("inv.applyConfirm")}</span>
          </div>
        )}
      </form>
    </>
  );
}

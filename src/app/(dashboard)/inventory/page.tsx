import Link from "next/link";
import { requirePerm } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { warehouseAllowed } from "@/modules/core/scope";
import { startCountAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";

export default async function Inventory({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, date } = await getFmt();
  const ctx = await requirePerm("stock:read");
  const db = tenantDb(ctx.tenantId);
  const whs = (await db.warehouse.findMany({ orderBy: { name: "asc" } })).filter((w) => warehouseAllowed(ctx.whScope, w.id));
  const counts = (await db.stockCount.findMany({ orderBy: { createdAt: "desc" }, take: 50 })).filter((c) => warehouseAllowed(ctx.whScope, c.warehouseId));
  const wn = new Map(whs.map((w) => [w.id, w.name]));
  return (
    <>
      <h1>{t("inv.title")}</h1>
      <div className="mute small">{t("inv.hint")}</div>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {can(ctx, "stock:write") && whs.length > 0 && (
        <form action={startCountAction} className="card row">
          <div><label>{t("inv.warehouse")}</label><select name="warehouseId" defaultValue={whs.find((w) => w.isDefault)?.id}>{whs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
          <button>{t("inv.start")}</button>
        </form>
      )}
      <div className="card" style={{ overflowX: "auto" }}>
        {!counts.length ? <div className="mute">{t("inv.none")}</div> : (
          <table><tbody>
            {counts.map((c) => (
              <tr key={c.id}>
                <td>{date(c.createdAt)}</td><td>{wn.get(c.warehouseId) ?? c.warehouseId}</td><td>{t(`inv.status.${c.status}` as Key)}</td>
                <td className="small mute">{c.status === "APPLIED" ? `${c.changedLines ?? 0} / Δ ${c.netUnits ?? 0}` : ""}</td>
                <td><Link href={`/inventory/${c.id}`}>{t("inv.open")}</Link></td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
    </>
  );
}

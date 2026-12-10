import Link from "next/link";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { uploadInbound } from "@/app/actions";
import { Badge, Notice, getFmt } from "@/lib/ui";

export default async function Inbound({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const docs = await tenantDb(ctx.tenantId).inboundDocument.findMany({ orderBy: { createdAt: "desc" }, take: 100 });

  return (
    <>
      <h1>{t("in.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {can(ctx, "inbound:approve") && (
        <form action={uploadInbound} className="card row" style={{ marginBottom: 16 }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label>{t("in.upload")}</label>
            <input type="file" name="file" accept=".pdf,.xml,.png,.jpg,.jpeg" required />
          </div>
          <button type="submit">{t("in.uploadBtn")}</button>
        </form>
      )}
      <p className="mute small">{t("in.hint")}</p>
      <table>
        <thead><tr><th>{t("in.col.received")}</th><th>{t("in.col.supplier")}</th><th>{t("in.col.number")}</th><th>{t("in.col.date")}</th><th className="r">{t("in.col.gross")}</th><th>{t("in.col.status")}</th></tr></thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <td><Link href={`/inbound/${d.id}`}>{date(d.createdAt)}</Link></td>
              <td>{d.supplierName ?? <span className="mute">{t("c.unknown")}</span>}</td>
              <td>{d.docNumber ?? "–"}</td>
              <td>{date(d.docDate)}</td>
              <td className="r">{d.grossCents != null ? eur(d.grossCents) : "–"}</td>
              <td><Badge v={d.status} /></td>
            </tr>
          ))}
          {!docs.length && <tr><td colSpan={6} className="mute">{t("in.empty")}</td></tr>}
        </tbody>
      </table>
    </>
  );
}

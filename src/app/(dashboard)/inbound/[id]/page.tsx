import Link from "next/link";
import { notFound } from "next/navigation";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { approveInbound, rejectInbound } from "@/app/actions";
import { Badge, Notice, enc, getFmt } from "@/lib/ui";
import { reasonText } from "@/i18n/reasons";

interface Meta { method?: string | null; reasons?: string[]; doc?: { expenseCategory?: string; iban?: string; taxGroups?: { rateBp: number; netCents: number; taxCents: number }[] } | null }

export default async function InboundDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; err?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const d = await tenantDb(ctx.tenantId).inboundDocument.findFirst({ where: { id } });
  if (!d) notFound();
  const meta = (d.aiExtraction ?? {}) as Meta;
  const editable = d.status !== "APPROVED" && d.status !== "REJECTED" && can(ctx, "inbound:approve");

  return (
    <>
      <p><Link href="/inbound">{t("ind.back")}</Link></p>
      <h1>{d.supplierName ?? t("ind.unknownSupplier")} <Badge v={d.status} /></h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {meta.reasons?.length ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <b>{t("ind.review")}</b>
          <ul className="reasons">{meta.reasons.map((r) => <li key={r}>{reasonText(r, t)}</li>)}</ul>
        </div>
      ) : null}
      <div className="grid2">
        <div className="card">
          <div><span className="mute">{t("ind.number")}:</span> {d.docNumber ?? "–"}</div>
          <div><span className="mute">{t("ind.date")}:</span> {date(d.docDate)}</div>
          <div><span className="mute">{t("ind.vatId")}:</span> {d.supplierVatId ?? "–"}</div>
          <div><span className="mute">{t("ind.iban")}:</span> {meta.doc?.iban ?? "–"}</div>
          <div><span className="mute">{t("ind.readBy")}:</span> {meta.method === "ai" ? t("ind.byAi") : meta.method ? t("ind.byXml") : "–"}{d.confidence != null && meta.method === "ai" ? ` · ${t("ind.confidence", { pct: (d.confidence * 100).toFixed(0) })}` : ""}</div>
          <p><a href={`/api/files?key=${enc(d.storageKey)}`}>{t("ind.open")}</a></p>
        </div>
        <div className="card">
          <div><span className="mute">{t("ind.net")}:</span> {d.netCents != null ? eur(d.netCents) : "–"}</div>
          <div><span className="mute">{t("ind.tax")}:</span> {d.taxCents != null ? eur(d.taxCents) : "–"}</div>
          <div><b>{t("ind.gross")}: {d.grossCents != null ? eur(d.grossCents) : "–"}</b></div>
          {meta.doc?.taxGroups?.map((g) => (
            <div key={g.rateBp} className="mute small">{t("ind.group", { rate: `${(g.rateBp / 100).toFixed(0)} %`, net: eur(g.netCents), tax: eur(g.taxCents) })}</div>
          ))}
          {meta.doc?.expenseCategory && <div className="mute small">{t("ind.category", { v: meta.doc.expenseCategory })}</div>}
        </div>
      </div>

      {editable && (
        <div className="card" style={{ marginTop: 16 }}>
          <form action={approveInbound}>
            <input type="hidden" name="docId" value={d.id} />
            <label>{t("ind.account")}{d.suggestedAccount ? ` – ${t("ind.suggest", { acc: d.suggestedAccount })}` : ""}</label>
            <div className="row">
              <input name="account" defaultValue={d.suggestedAccount ?? ""} pattern="\d{4,8}" required placeholder={t("ind.accountPh")} style={{ maxWidth: 200 }} />
              <button type="submit">{t("ind.approve")}</button>
            </div>
          </form>
          <form action={rejectInbound} style={{ marginTop: 10 }}>
            <input type="hidden" name="docId" value={d.id} />
            <button className="sec" type="submit">{t("ind.reject")}</button>
          </form>
        </div>
      )}
    </>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { getContext } from "@/lib/auth";
import { tenantDb } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { orderTagAction, shipManualAction, registerReturnAction, acceptQuoteAction, createDocumentAction, createLabelAction, issueInvoiceAction, issueAdvanceAction, setOrderCustomStatusAction } from "@/app/actions";
import type { Key } from "@/i18n/dict/de";
import { Badge, Notice, enc, getFmt } from "@/lib/ui";

export default async function OrderDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; err?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { t, eur, date } = await getFmt();
  const ctx = await getContext();
  const o = await tenantDb(ctx.tenantId).order.findFirst({
    where: { id },
    include: { customStatus: { select: { name: true, color: true } }, items: true, customer: true, shipments: true, invoices: true, channel: { select: { type: true } } },
  });
  if (!o) notFound();
  const csList = await tenantDb(ctx.tenantId).customStatus.findMany({ orderBy: { name: "asc" }, take: 20 });
  const docs = await tenantDb(ctx.tenantId).businessDocument.findMany({ where: { orderId: o.id }, orderBy: { createdAt: "asc" } });
  const addr = o.shippingAddress as { name?: string; line1?: string; line2?: string; postalCode?: string; city?: string; country?: string };
  const hasInvoice = o.invoices.filter((i) => i.kind === "INVOICE" && !i.isAdvance).length > o.invoices.filter((i) => i.kind === "CREDIT_NOTE" && !o.invoices.find((x) => x.id === i.correctsInvoiceId)?.isAdvance).length;
  const shipped = o.status === "SHIPPED" || o.status === "DELIVERED";

  return (
    <>
      <p><Link href="/orders">{t("od.back")}</Link></p>
      <h1>{o.orderNumber} <Badge v={o.status} />{o.customStatus && <> <span className={`badge ${o.customStatus.color}`}>{o.customStatus.name}</span></>}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {csList.length > 0 && can(ctx, "orders:write") && (
        <form action={setOrderCustomStatusAction} className="row" style={{ marginBottom: 12 }}>
          <input type="hidden" name="orderId" value={o.id} />
          <label className="small">{t("od.customStatus")}</label>
          <select name="statusId" defaultValue={o.customStatusId ?? ""}><option value="">{t("od.csNone")}</option>{csList.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <button className="sec">{t("od.csSave")}</button>
        </form>
      )}
      <div className="row" style={{ marginBottom: 16 }}>
        {can(ctx, "invoices:issue") && !hasInvoice && (
          <form action={issueInvoiceAction}><input type="hidden" name="orderId" value={o.id} /><button>{t("od.createInvoice")}</button></form>
        )}
        {can(ctx, "invoices:issue") && (["QUOTE", "PROFORMA", "ORDER_CONFIRMATION", "DELIVERY_NOTE"] as const).map((ty) => (
          <form key={ty} action={createDocumentAction}><input type="hidden" name="orderId" value={o.id} /><input type="hidden" name="type" value={ty} />
            <button className="sec">{t("doc.create", { type: t(`doc.${ty}` as Key) })}</button></form>
        ))}
        {can(ctx, "shipping:write") && !shipped && (
          <form action={createLabelAction}><input type="hidden" name="orderId" value={o.id} /><button className="sec">{t("od.createLabel")}</button></form>
        )}
      </div>
      <div className="grid2">
        <div className="card">
          <b>{t("od.shipTo")}</b>
          <div>{addr.name ?? o.customer?.name}<br />{addr.line1} {addr.line2}<br />{addr.postalCode} {addr.city}<br />{addr.country}</div>
          <div className="mute small" style={{ marginTop: 8 }}>{o.customer?.email} · {o.channel?.type ?? t("od.manual")} · {date(o.placedAt)}</div>
        </div>
        <div className="card">
          <b>{t("od.payment")}</b>
          <div>{eur(o.totalCents)} <span className="mute small">{t("od.inclShipping", { amount: eur(o.shippingCents) })}</span></div>
          <div className="mute small">{t("od.paymentStatus", { status: o.paymentStatus })}{o.channelFeesCents ? ` · ${t("od.fees", { amount: eur(o.channelFeesCents) })}` : ""}</div>
        </div>
      </div>
      <div className="row" style={{ margin: "8px 0" }}>
        {o.tags.map((x) => (
          <form key={x} action={orderTagAction} style={{ display: "inline" }}><input type="hidden" name="orderId" value={o.id} /><input type="hidden" name="remove" value={x} />
            <span className="badge">#{x}</span>{can(ctx, "orders:write") && <button className="sec" title={t("bd.remove")}>×</button>}</form>
        ))}
        {can(ctx, "orders:write") && (
          <form action={orderTagAction} className="row"><input type="hidden" name="orderId" value={o.id} />
            <input name="tag" maxLength={30} placeholder={t("od.tagPh")} style={{ width: 160 }} /><button className="sec">{t("bd.add")}</button></form>
        )}
      </div>
      <h2>{t("od.items")}</h2>
      <table>
        <thead><tr><th>{t("od.sku")}</th><th>{t("od.article")}</th><th className="r">{t("od.qty")}</th><th className="r">{t("od.unit")}</th><th className="r">{t("od.vat")}</th></tr></thead>
        <tbody>
          {o.items.map((i) => (
            <tr key={i.id}><td>{i.sku || <span className="warn">{t("c.missing")}</span>}</td><td>{i.name}{!i.productId && <div className="warn small">{t("od.noProduct")}</div>}</td>
              <td className="r">{i.quantity}</td><td className="r">{eur(i.unitPriceCents)}</td><td className="r">{(i.taxRateBp / 100).toFixed(0)} %</td></tr>
          ))}
        </tbody>
      </table>
      {can(ctx, "shipping:write") && !shipped && (
        <>
          <h2>{t("ship.manual")}</h2>
          <form action={shipManualAction} className="card" encType="multipart/form-data">
            <input type="hidden" name="orderId" value={o.id} />
            <div className="row">
              <div><label>{t("ship.carrier")}</label><select name="carrier">{["DPD", "GLS", "HERMES", "DP", "DHL", "OTHER"].map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
              <div><label>{t("ship.tracking")}</label><input name="tracking" required /></div>
              <div><label>{t("ship.labelFile")}</label><input type="file" name="label" accept="application/pdf" /></div>
            </div>
            <p><label><input type="checkbox" name="notify" defaultChecked /> {t("ship.notify")}</label></p>
            <button type="submit">{t("ship.submit")}</button>
            {" "}<a href={`/api/export/shipments?id=${o.id}`}>{t("ship.csv")}</a>
          </form>
        </>
      )}
      {can(ctx, "invoices:issue") && o.status !== "NEW" && (
        <>
          <h2>{t("ret.title")}</h2>
          <form action={registerReturnAction} className="card">
            <input type="hidden" name="orderId" value={o.id} />
            <table><tbody>
              {o.items.map((i) => (
                <tr key={i.id}><td>{i.sku} – {i.name}</td><td className="r">{i.quantity}</td>
                  <td><input name={`qty_${i.id}`} type="number" min={0} max={i.quantity} placeholder={t("ret.qty")} style={{ width: 110 }} /></td></tr>
              ))}
            </tbody></table>
            <p><input name="reason" placeholder={t("ret.reason")} required /></p>
            <p><label><input type="checkbox" name="restock" defaultChecked /> {t("ret.restock")}</label></p>
            <p><label><input type="checkbox" name="refund" defaultChecked={hasInvoice} /> {t("ret.refund")}</label></p>
            <button type="submit">{t("ret.submit")}</button>
          </form>
        </>
      )}
      {can(ctx, "invoices:issue") && !hasInvoice && (
        <form action={issueAdvanceAction} className="card row">
          <input type="hidden" name="orderId" value={o.id} />
          <b>{t("adv.title")}</b>
          <input name="percent" type="number" min={1} max={99} step="0.1" placeholder={t("adv.percent")} style={{ width: 110 }} />
          <input name="amount" inputMode="decimal" placeholder={t("adv.amount")} style={{ width: 150 }} />
          <button className="sec">{t("adv.create")}</button>
          <div className="mute small" style={{ flexBasis: "100%" }}>{t("adv.hint")}</div>
        </form>
      )}
      <h2>{t("od.docs")}</h2>
      <table>
        <tbody>
          {o.invoices.map((i) => (
            <tr key={i.id}><td><Badge v={i.kind} />{i.isAdvance && <> <span className="badge amber">{t("adv.badge")}</span></>} {i.number}</td><td>{eur(i.grossCents)}</td>
              <td>{i.pdfStorageKey && <a href={`/api/files?key=${enc(i.pdfStorageKey)}`}>PDF</a>} {i.xmlStorageKey && <a href={`/api/files?key=${enc(i.xmlStorageKey)}`}>XML</a>}</td></tr>
          ))}
          {docs.map((d) => (
            <tr key={d.id}><td>{t(`doc.${d.type}` as Key)} {d.number}</td><td>{d.type === "DELIVERY_NOTE" ? "" : eur(d.grossCents)}</td>
              <td>{d.pdfStorageKey && <a href={`/api/files?key=${enc(d.pdfStorageKey)}`}>PDF</a>}
                {d.type === "QUOTE" && d.status !== "ACCEPTED" && can(ctx, "invoices:issue") && (
                  <form action={acceptQuoteAction} style={{ display: "inline" }}><input type="hidden" name="documentId" value={d.id} /><input type="hidden" name="orderId" value={o.id} /> <button className="sec">{t("doc.accept")}</button></form>
                )}</td></tr>
          ))}
          {o.shipments.map((s) => (
            <tr key={s.id}><td>{t("od.track", { no: s.trackingNumber ?? "" })}</td><td>{s.status}</td>
              <td>{s.labelStorageKey && <a href={`/api/files?key=${enc(s.labelStorageKey)}`}>{t("od.label")}</a>} {s.customsDocKey && <a href={`/api/files?key=${enc(s.customsDocKey)}`}>{t("od.customs")}</a>}</td></tr>
          ))}
          {!o.invoices.length && !o.shipments.length && !docs.length && <tr><td className="mute">{t("od.noDocs")}</td></tr>}
        </tbody>
      </table>
    </>
  );
}

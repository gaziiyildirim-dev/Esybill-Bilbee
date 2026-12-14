import { createPdf } from "../documents/fonts";
import { accentOf, drawLogo, footerOf, type PdfLayout } from "../documents/layout";
import type { InvoiceDraft } from "./types";
import { exemptionText } from "./xml-cii";
import { formatDateDe, formatMoney } from "./format";

/** İnsan okuyabilir fatura PDF'i (düz PDF). ZUGFeRD için XML'in PDF/A-3'e gömülmesi ayrı bir adımdır (FacturXEmbedder). */
export function renderInvoicePdf(d: InvoiceDraft, number: string, layout?: PdfLayout): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const doc = createPdf({ size: "A4", margin: 50, info: { Title: number } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);

    const accent = accentOf(layout);
    const formatEur = (c: number) => formatMoney(c, d.currency);
    drawLogo(doc, layout);
    const credit = d.kind === "CREDIT_NOTE";
    const s = d.seller;
    const b = d.buyer;

    doc.fontSize(9).fillColor("#555").text(`${s.name} · ${s.line1} · ${s.postalCode} ${s.city}`);
    doc.moveDown(1).fillColor("#000").fontSize(11);
    if (b.company) doc.text(b.company);
    doc.text(b.name).text(b.line1).text(`${b.postalCode} ${b.city}`).text(b.country);

    doc.moveDown(2).fontSize(18).fillColor(accent).text(credit ? "Gutschrift / Storno" : d.isAdvance ? "Anzahlungsrechnung" : d.precedingInvoices?.length ? "Schlussrechnung" : "Rechnung").fillColor("#000");
    doc.fontSize(10).moveDown(0.5);
    doc.text(`Nummer: ${number}`);
    doc.text(d.isAdvance ? `Datum: ${formatDateDe(d.issueDate)}` : `Datum: ${formatDateDe(d.issueDate)}   Lieferdatum: ${formatDateDe(d.deliveryDate)}`);
    if (d.orderNumber) doc.text(`Bestellung: ${d.orderNumber}`);
    if (credit && d.correctsNumber) doc.text(`Storno zu Rechnung: ${d.correctsNumber}${d.reason ? ` (${d.reason})` : ""}`);
    for (const p of d.precedingInvoices ?? []) doc.text(`Bezug: Anzahlungsrechnung ${p.number} vom ${formatDateDe(p.date)}`);
    if (d.isAdvance) doc.text("Anzahlung auf eine noch zu erbringende Lieferung/Leistung.");
    if (b.vatId) doc.text(`USt-IdNr. Kunde: ${b.vatId}`);

    doc.moveDown(1);
    const col = { pos: 50, desc: 80, qty: 330, rate: 380, net: 430 };
    const y0 = doc.y;
    doc.font("Helvetica-Bold");
    doc.text("Pos", col.pos, y0).text("Beschreibung", col.desc, y0).text("Menge", col.qty, y0).text("USt", col.rate, y0).text("Netto", col.net, y0, { width: 115, align: "right" });
    doc.font("Helvetica").moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).stroke();
    doc.moveDown(0.5);
    for (const l of d.lines) {
      const y = doc.y;
      doc.text(String(l.position), col.pos, y).text(l.description, col.desc, y, { width: 240 })
        .text(String(l.quantity), col.qty, y).text(`${(l.taxRateBp / 100).toFixed(0)} %`, col.rate, y)
        .text(formatEur(l.netCents), col.net, y, { width: 115, align: "right" });
      doc.moveDown(0.3);
    }

    doc.moveDown(1).x = 50;
    const right = (label: string, v: string, bold = false) => {
      const y = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").text(label, 330, y).text(v, 430, y, { width: 115, align: "right" });
    };
    right("Netto", formatEur(d.netCents));
    right("Umsatzsteuer", formatEur(d.taxCents));
    right("Gesamtbetrag", formatEur(d.grossCents), true);
    if (d.paidCents) right("Bereits bezahlt", formatEur(d.paidCents));
    if (d.fx) {
      doc.moveDown(0.5).font("Helvetica").fontSize(9).x = 50;
      doc.text(`Umsatzsteuer in EUR: ${formatMoney(d.fx.taxCentsEur, "EUR")} (Umrechnungskurs: 1 EUR = ${d.fx.rate.toFixed(4).replace(".", ",")} ${d.currency}, Referenzkurs vom ${formatDateDe(d.fx.rateDate)})`);
      doc.fontSize(10);
    }

    const note = exemptionText(d.taxScheme);
    doc.font("Helvetica").moveDown(1.5);
    doc.x = 50;
    if (note) doc.text(note);
    if (d.taxScheme === "REVERSE_CHARGE") doc.text(`USt-IdNr. Verkäufer: ${s.vatId}`);
    if (!credit && d.grossCents - d.paidCents > 0) {
      doc.moveDown(0.5).text(`Zahlbar bis ${formatDateDe(d.dueDate)}.`);
    }
    doc.moveDown(1).fontSize(8).fillColor("#555");
    doc.text([s.name, s.vatId && `USt-IdNr. ${s.vatId}`, s.taxNumber && `St.-Nr. ${s.taxNumber}`, s.iban && `IBAN ${s.iban}`, s.bic && `BIC ${s.bic}`].filter(Boolean).join(" · "));
    const foot = footerOf(layout);
    if (foot) doc.moveDown(0.5).fillColor(accent).text(foot, 50, doc.y, { width: 495 });
    doc.end();
  });
}

/** ZUGFeRD: XML'i PDF/A-3 içine gömer. Gerçek uygulama (Mustang/Java sidecar vb.) enjekte edilir. */
export interface FacturXEmbedder {
  embed(pdf: Uint8Array, xml: string): Promise<Uint8Array>;
}

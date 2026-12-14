import { createPdf } from "../documents/fonts";
import { accentOf, drawLogo, footerOf, type PdfLayout } from "../documents/layout";
import { formatDateDe, formatEur } from "../invoicing/format";

export interface PoPdfData {
  number: string; date: Date; note?: string | null; currency?: string;
  buyer: { name: string; line1?: string; postalCode?: string; city?: string; vatId?: string | null; email?: string | null; phone?: string | null };
  supplier: { name: string; email?: string | null; vatId?: string | null };
  lines: { sku: string; name: string; supplierSku?: string | null; qty: number; unitCents: number }[];
}

/** Toplam (tam sayı kuruş). Tedarikçi siparişi vergi belgesi DEĞİLDİR: net tutarlar; KDV tedarikçi faturasında. */
export const poTotalCents = (lines: { qty: number; unitCents: number }[]) => lines.reduce((s, l) => s + l.qty * l.unitCents, 0);

/** Tedarikçiye giden sipariş (Bestellung) PDF'i. Tedarikçi tarafı için Almanca/İngilizce iki dilli sabit başlıklar. */
export function renderPoPdf(d: PoPdfData, layout?: PdfLayout): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const doc = createPdf({ size: "A4", margin: 50, info: { Title: `Bestellung ${d.number}` } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
    drawLogo(doc, layout);
    const b = d.buyer;
    doc.fontSize(9).fillColor("#555").text([b.name, b.line1, [b.postalCode, b.city].filter(Boolean).join(" ")].filter(Boolean).join(" · "));
    doc.moveDown(1).fillColor("#000").fontSize(11).text(d.supplier.name);
    if (d.supplier.vatId) doc.fontSize(9).text(`USt-IdNr.: ${d.supplier.vatId}`);
    doc.moveDown(2).fontSize(18).fillColor(accentOf(layout)).text("Bestellung / Purchase order").fillColor("#000");
    doc.fontSize(10).moveDown(0.5).text(`Nr. / No.: ${d.number}`).text(`Datum / Date: ${formatDateDe(d.date)}`);
    if (b.vatId) doc.text(`USt-IdNr. / VAT ID: ${b.vatId}`);
    if (b.email || b.phone) doc.text(`Kontakt / Contact: ${[b.email, b.phone].filter(Boolean).join(" · ")}`);
    doc.moveDown(1);
    const col = { pos: 50, desc: 80, qty: 340, unit: 390, sum: 460 };
    const y0 = doc.y;
    doc.font("Helvetica-Bold");
    doc.text("Pos", col.pos, y0).text("Artikel / Item", col.desc, y0).text("Menge", col.qty, y0).text("Einzel", col.unit, y0, { width: 65, align: "right" }).text("Summe", col.sum, y0, { width: 85, align: "right" });
    doc.font("Helvetica").moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).stroke();
    doc.moveDown(0.5);
    d.lines.forEach((l, i) => {
      const y = doc.y;
      if (y > 720) { doc.addPage(); }
      const yy = doc.y;
      doc.text(String(i + 1), col.pos, yy)
        .text(`${l.sku}${l.supplierSku ? ` (${l.supplierSku})` : ""} · ${l.name}`, col.desc, yy, { width: 250 })
        .text(String(l.qty), col.qty, yy)
        .text(formatEur(l.unitCents), col.unit, yy, { width: 65, align: "right" })
        .text(formatEur(l.qty * l.unitCents), col.sum, yy, { width: 85, align: "right" });
      doc.moveDown(0.3);
    });
    doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).stroke();
    doc.moveDown(0.6).font("Helvetica-Bold").text(`Gesamt netto / Total net: ${formatEur(poTotalCents(d.lines))}`, 50, doc.y, { align: "right", width: 495 }).font("Helvetica");
    if (d.note) doc.moveDown(1).fontSize(9).text(d.note.slice(0, 500), 50);
    const f = footerOf(layout);
    if (f) doc.moveDown(2).fontSize(8).fillColor("#555").text(f);
    doc.end();
  });
}

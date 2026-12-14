import { createPdf } from "./fonts";
import { accentOf, drawLogo, footerOf, type PdfLayout } from "./layout";
import type { DocType } from "@prisma/client";
import type { InvoiceDraft } from "../invoicing/types";
import { formatMoney } from "../invoicing/format";
import type { Lang } from "../../i18n/config";

/** Belge dili: 7 UI dilinin hepsi. Yazı tipi betiğe göre otomatik seçilir (fonts.ts); Arapça için RTL sıralama uygulanır. */
export type DocLang = Lang;
type Labels = { QUOTE: string; PROFORMA: string; ORDER_CONFIRMATION: string; DELIVERY_NOTE: string; no: string; date: string; valid: string; order: string; pos: string; desc: string; qty: string; vat: string; net: string; sku: string; tax: string; total: string; subtotal: string; legal: string };
const L: Record<Lang, Labels> = {
  de: { QUOTE: "Angebot", PROFORMA: "Proformarechnung", ORDER_CONFIRMATION: "Auftragsbestätigung", DELIVERY_NOTE: "Lieferschein", no: "Nummer", date: "Datum", valid: "Gültig bis", order: "Bestellung", pos: "Pos", desc: "Beschreibung", qty: "Menge", vat: "USt", net: "Netto", sku: "Artikelnr.", tax: "Umsatzsteuer", total: "Gesamtbetrag", subtotal: "Netto", legal: "Dies ist keine Rechnung." },
  en: { QUOTE: "Quote", PROFORMA: "Pro forma invoice", ORDER_CONFIRMATION: "Order confirmation", DELIVERY_NOTE: "Delivery note", no: "Number", date: "Date", valid: "Valid until", order: "Order", pos: "No.", desc: "Description", qty: "Qty", vat: "VAT", net: "Net", sku: "SKU", tax: "VAT", total: "Total", subtotal: "Net", legal: "This is not an invoice." },
  tr: { QUOTE: "Teklif", PROFORMA: "Proforma fatura", ORDER_CONFIRMATION: "Sipariş onayı", DELIVERY_NOTE: "İrsaliye", no: "Numara", date: "Tarih", valid: "Geçerlilik", order: "Sipariş", pos: "No", desc: "Açıklama", qty: "Adet", vat: "KDV", net: "Net", sku: "Stok kodu", tax: "KDV", total: "Toplam", subtotal: "Net", legal: "Bu bir fatura değildir." },
  zh: { QUOTE: "报价单", PROFORMA: "形式发票", ORDER_CONFIRMATION: "订单确认", DELIVERY_NOTE: "送货单", no: "编号", date: "日期", valid: "有效期至", order: "订单", pos: "序号", desc: "说明", qty: "数量", vat: "增值税", net: "净额", sku: "货号", tax: "增值税", total: "合计", subtotal: "净额", legal: "本文件不是发票。" },
  tw: { QUOTE: "報價單", PROFORMA: "形式發票", ORDER_CONFIRMATION: "訂單確認", DELIVERY_NOTE: "送貨單", no: "編號", date: "日期", valid: "有效期至", order: "訂單", pos: "序號", desc: "說明", qty: "數量", vat: "營業稅", net: "淨額", sku: "貨號", tax: "營業稅", total: "合計", subtotal: "淨額", legal: "本檔案不是發票。" },
  ar: { QUOTE: "عرض سعر", PROFORMA: "فاتورة شكلية", ORDER_CONFIRMATION: "تأكيد الطلب", DELIVERY_NOTE: "إشعار التسليم", no: "الرقم", date: "التاريخ", valid: "صالح حتى", order: "الطلب", pos: "م", desc: "الوصف", qty: "الكمية", vat: "ض.ق.م", net: "الصافي", sku: "رمز الصنف", tax: "ضريبة القيمة المضافة", total: "الإجمالي", subtotal: "الصافي", legal: "هذه ليست فاتورة." },
  ru: { QUOTE: "Коммерческое предложение", PROFORMA: "Проформа-счёт", ORDER_CONFIRMATION: "Подтверждение заказа", DELIVERY_NOTE: "Накладная", no: "Номер", date: "Дата", valid: "Действительно до", order: "Заказ", pos: "№", desc: "Описание", qty: "Кол-во", vat: "НДС", net: "Нетто", sku: "Артикул", tax: "НДС", total: "Итого", subtotal: "Нетто", legal: "Это не счёт-фактура." },
  es: { QUOTE: "Presupuesto", PROFORMA: "Factura proforma", ORDER_CONFIRMATION: "Confirmación de pedido", DELIVERY_NOTE: "Albarán", no: "Número", date: "Fecha", valid: "Válido hasta", order: "Pedido", pos: "Nº", desc: "Descripción", qty: "Cant.", vat: "IVA", net: "Neto", sku: "Ref.", tax: "IVA", total: "Total", subtotal: "Neto", legal: "Esto no es una factura." },
};

const LOCALE: Record<Lang, string> = { de: "de-DE", en: "en-GB", tr: "tr-TR", zh: "zh-CN", tw: "zh-TW", ar: "ar-EG-u-nu-latn", ru: "ru-RU", es: "es-ES" };
const date = (d: Date, lang: DocLang) => new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "Europe/Berlin" }).format(d);

export function renderDocumentPdf(a: { type: DocType; draft: InvoiceDraft; number: string; lang: DocLang; validUntil?: Date | null; layout?: PdfLayout }): Promise<Uint8Array> {
  const { draft: d, type } = a;
  const formatEur = (c: number) => formatMoney(c, d.currency);
  const l = L[a.lang];
  return new Promise((resolve, reject) => {
    const doc = createPdf({ size: "A4", margin: 50, info: { Title: `${l[type]} ${a.number}` } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
    const s = d.seller, b = d.buyer;
    const accent = accentOf(a.layout);
    drawLogo(doc, a.layout);
    doc.fontSize(9).fillColor("#555").text(`${s.name} · ${s.line1} · ${s.postalCode} ${s.city}`);
    doc.moveDown(1).fillColor("#000").fontSize(11);
    if (b.company) doc.text(b.company);
    doc.text(b.name).text(b.line1).text(`${b.postalCode} ${b.city}`).text(b.country);
    doc.moveDown(2).fontSize(18).fillColor(accent).text(l[type]).fillColor("#000");
    doc.fontSize(10).moveDown(0.5);
    doc.text(`${l.no}: ${a.number}`).text(`${l.date}: ${date(d.issueDate, a.lang)}`);
    if (type === "QUOTE" && a.validUntil) doc.text(`${l.valid}: ${date(a.validUntil, a.lang)}`);
    if (d.orderNumber) doc.text(`${l.order}: ${d.orderNumber}`);
    doc.moveDown(1);
    const priced = type !== "DELIVERY_NOTE";
    const col = { pos: 50, desc: 80, qty: priced ? 330 : 450, rate: 380, net: 430 };
    const y0 = doc.y;
    doc.font("Helvetica-Bold").text(l.pos, col.pos, y0).text(priced ? l.desc : `${l.sku} / ${l.desc}`, col.desc, y0).text(l.qty, col.qty, y0);
    if (priced) doc.text(l.vat, col.rate, y0).text(l.net, col.net, y0, { width: 115, align: "right" });
    doc.font("Helvetica").moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).stroke().moveDown(0.5);
    for (const ln of d.lines) {
      const y = doc.y;
      doc.text(String(ln.position), col.pos, y).text(priced || !ln.sku ? ln.description : `${ln.sku} – ${ln.description}`, col.desc, y, { width: priced ? 240 : 350 }).text(String(ln.quantity), col.qty, y);
      if (priced) doc.text(`${(ln.taxRateBp / 100).toFixed(0)} %`, col.rate, y).text(formatEur(ln.netCents), col.net, y, { width: 115, align: "right" });
      doc.moveDown(0.3);
    }
    if (priced) {
      doc.moveDown(1).x = 50;
      const right = (label: string, v: string, bold = false) => {
        const y = doc.y;
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").text(label, 330, y).text(v, 430, y, { width: 115, align: "right" });
      };
      right(l.subtotal, formatEur(d.netCents)); right(l.tax, formatEur(d.taxCents)); right(l.total, formatEur(d.grossCents), true);
    }
    doc.font("Helvetica").moveDown(1.5).fontSize(8).fillColor("#555");
    doc.x = 50;
    if (type !== "DELIVERY_NOTE") doc.text(l.legal);
    doc.text([s.name, s.vatId && `USt-IdNr. ${s.vatId}`, s.taxNumber && `St.-Nr. ${s.taxNumber}`].filter(Boolean).join(" · "));
    const foot = footerOf(a.layout);
    if (foot) doc.moveDown(0.5).fillColor(accent).text(foot, 50, doc.y, { width: 495 });
    doc.end();
  });
}

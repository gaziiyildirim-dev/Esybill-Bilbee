import { AppError } from "../core/errors";

/** Tenant'a özel PDF görünümü. Yalnızca görsel katman: e-fatura XML'i ve vergi içeriği etkilenmez. */
export interface PdfLayout { accent?: string | null; footer?: string | null; logo?: Uint8Array | Buffer | null }

export const MAX_LOGO_BYTES = 200 * 1024;
export const MAX_FOOTER = 300;
export const isHexColor = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);

/** Magic-byte kontrolü: yalnızca PNG veya JPEG. */
export function logoType(b: Uint8Array): "png" | "jpg" | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  return null;
}
export function validateLogo(b: Uint8Array) {
  if (b.length > MAX_LOGO_BYTES) throw new AppError("logo_big", { kb: MAX_LOGO_BYTES / 1024 });
  if (!logoType(b)) throw new AppError("logo_invalid");
}

import type PDFDocument from "pdfkit";
type Doc = InstanceType<typeof PDFDocument>;
/** Sayfa başına logo çizer; logo varsa metin başlangıcını aşağı iter. */
export function drawLogo(doc: Doc, layout?: PdfLayout) {
  if (!layout?.logo || !logoType(layout.logo)) return;
  try {
    doc.image(Buffer.from(layout.logo), 50, 30, { fit: [160, 55] });
    doc.y = 100; doc.x = 50;
  } catch { /* bozuk logo belgeyi engellemez */ }
}
export const accentOf = (layout?: PdfLayout) => (layout?.accent && isHexColor(layout.accent) ? layout.accent : "#000000");
export const footerOf = (layout?: PdfLayout) => (layout?.footer ?? "").trim().slice(0, MAX_FOOTER);

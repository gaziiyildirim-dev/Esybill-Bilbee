import PDFDocument from "pdfkit";
import { existsSync } from "node:fs";
import path from "node:path";

/** Unicode PDF yazı tipleri (Noto): Latin/Latin-Ext/Kiril/Yunanca → Noto Sans, Çince/Japonca/Korece → Noto Sans SC, Arapça → Noto Sans Arabic.
 *  Dosyalar npm paketlerinden (@expo-google-fonts/*) çalışma anında okunur; pdfkit yalnızca kullanılan glifleri PDF'e gömer. */
export type Script = "latin" | "cjk" | "arabic";

const FILES: Record<Script, { regular: string; bold: string }> = {
  latin: { regular: "noto-sans/400Regular/NotoSans_400Regular.ttf", bold: "noto-sans/700Bold/NotoSans_700Bold.ttf" },
  cjk: { regular: "noto-sans-sc/400Regular/NotoSansSC_400Regular.ttf", bold: "noto-sans-sc/700Bold/NotoSansSC_700Bold.ttf" },
  arabic: { regular: "noto-sans-arabic/400Regular/NotoSansArabic_400Regular.ttf", bold: "noto-sans-arabic/700Bold/NotoSansArabic_700Bold.ttf" },
};
const fontPath = (rel: string) => path.join(process.cwd(), "node_modules", "@expo-google-fonts", rel);

export function detectScript(text: string): Script {
  if (/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(text)) return "arabic";
  if (/[⺀-鿿가-힯豈-﫿＀-￯　-〿]/.test(text)) return "cjk";
  return "latin";
}

type Doc = InstanceType<typeof PDFDocument>;

/** Helvetica yerine geçer: her metin için betiğe uygun yazı tipini otomatik seçer; doc.font("Helvetica-Bold") kalın durumu belirler. */
export function createPdf(options: ConstructorParameters<typeof PDFDocument>[0]): Doc {
  const doc = new PDFDocument(options);
  const names = new Set<string>();
  let bold = false;
  const origFont = doc.font.bind(doc) as (n: string) => Doc;
  const origText = doc.text.bind(doc) as (...a: unknown[]) => Doc;
  const reg = (script: Script, b: boolean) => {
    const name = `${script}${b ? "-bold" : ""}`;
    if (!names.has(name)) {
      const p = fontPath(b ? FILES[script].bold : FILES[script].regular);
      if (!existsSync(p)) throw new Error(`PDF font missing: ${p} (npm install @expo-google-fonts/*)`);
      doc.registerFont(name, p); names.add(name);
    }
    return name;
  };
  (doc as unknown as { font: (n: string) => Doc }).font = (n: string) => { bold = /bold/i.test(n); return origFont(reg("latin", bold)); };
  (doc as unknown as { text: (...a: unknown[]) => Doc }).text = (...a: unknown[]) => {
    if (typeof a[0] === "string") {
      const sc = detectScript(a[0]);
      origFont(reg(sc, bold));
    }
    return origText(...a);
  };
  origFont(reg("latin", false));
  return doc;
}

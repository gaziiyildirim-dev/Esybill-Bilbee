import "./globals.css";
import type { ReactNode } from "react";
import { getLang } from "@/i18n/server";
import { RTL } from "@/i18n/config";

export const metadata = { title: "saas-erp", description: "Orders, shipping, invoicing and accounting in one system" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang = await getLang();
  return (
    <html lang={lang === "tw" ? "zh-TW" : lang} dir={RTL.has(lang) ? "rtl" : "ltr"}>
      <body>{children}</body>
    </html>
  );
}

import type { ReactNode } from "react";
import { getT } from "@/i18n/server";
import { LangSwitcher } from "@/i18n/LangSwitcher";

export const dynamic = "force-dynamic";
export default async function AuthLayout({ children }: { children: ReactNode }) {
  const { lang } = await getT();
  return (
    <div className="authbox">
      <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 12, textAlign: "center" }}>saas-erp</div>
      {children}
      <div className="authlang"><LangSwitcher lang={lang} label="" /></div>
    </div>
  );
}

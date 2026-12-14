import Link from "next/link";
import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { ssoStartAction } from "@/app/auth-actions";

export default async function SsoLogin({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={ssoStartAction} className="card">
        <h1>{t("auth.sso.title")}</h1>
        <label>{t("auth.email")}<input name="email" type="email" autoComplete="username" required autoFocus /></label>
        <button>{t("auth.sso.submit")}</button>
        <div className="alt"><Link href="/login">{t("auth.sso.back")}</Link></div>
      </form>
    </>
  );
}

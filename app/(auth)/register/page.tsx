import Link from "next/link";
import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { registerAction } from "@/app/auth-actions";

export default async function Register({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getT();
  if (process.env.DISABLE_SIGNUP === "1") return <Notice msg={t("err.signup_disabled")} kind="error" />;
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={registerAction} className="card">
        <h1>{t("auth.register.title")}</h1>
        <label>{t("auth.company")}<input name="company" required minLength={2} maxLength={120} autoFocus /></label>
        <label>{t("auth.name")}<input name="name" autoComplete="name" maxLength={120} /></label>
        <label>{t("auth.email")}<input name="email" type="email" autoComplete="username" required /></label>
        <label>{t("auth.password")}<input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} /><span className="small">{t("auth.password.hint")}</span></label>
        <button>{t("auth.register.submit")}</button>
        <div className="alt"><Link href="/login">{t("auth.haveAccount")}</Link></div>
      </form>
    </>
  );
}

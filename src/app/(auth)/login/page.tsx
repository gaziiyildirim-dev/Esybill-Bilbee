import Link from "next/link";
import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { loginAction } from "@/app/auth-actions";
import { devAuthAllowed } from "@/lib/auth";
import { PasskeyLogin } from "./PasskeyLogin";

export default async function Login({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form action={loginAction} className="card">
        <h1>{t("auth.login.title")}</h1>
        <label>{t("auth.email")}<input name="email" type="email" autoComplete="username" required autoFocus /></label>
        <label>{t("auth.password")}<input name="password" type="password" autoComplete="current-password" required /></label>
        <button>{t("auth.login.submit")}</button>
        <div className="alt"><Link href="/forgot">{t("auth.forgot.link")}</Link>{process.env.DISABLE_SIGNUP !== "1" && <Link href="/register">{t("auth.register.link")}</Link>}</div>
        <PasskeyLogin label={t("auth.passkey.login")} failed={t("err.passkey_failed")} />
        <div className="alt"><Link href="/login/sso">{t("auth.sso.link")}</Link></div>
        {devAuthAllowed() && <div className="small mute">dev: <a href="/dev-login">/dev-login</a></div>}
      </form>
    </>
  );
}

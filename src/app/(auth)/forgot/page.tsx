import Link from "next/link";
import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { forgotAction } from "@/app/auth-actions";

export default async function Forgot({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form action={forgotAction} className="card">
        <h1>{t("auth.forgot.title")}</h1>
        <label>{t("auth.email")}<input name="email" type="email" required autoFocus /></label>
        <button>{t("auth.forgot.submit")}</button>
        <div className="alt"><Link href="/login">{t("auth.haveAccount")}</Link></div>
      </form>
    </>
  );
}

import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { resetAction } from "@/app/auth-actions";

export default async function Reset({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ err?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={resetAction} className="card">
        <h1>{t("auth.reset.title")}</h1>
        <input type="hidden" name="token" value={token} />
        <label>{t("auth.password")}<input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} autoFocus /><span className="small">{t("auth.password.hint")}</span></label>
        <button>{t("auth.reset.submit")}</button>
      </form>
    </>
  );
}

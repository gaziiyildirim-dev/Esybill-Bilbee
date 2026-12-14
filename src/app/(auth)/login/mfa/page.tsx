import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { logoutAction, mfaLoginAction } from "@/app/auth-actions";

export default async function Mfa({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={mfaLoginAction} className="card">
        <h1>{t("auth.mfa.title")}</h1>
        <div className="mute small">{t("auth.mfa.hint")}</div>
        <label>{t("auth.mfa.code")}<input name="code" inputMode="text" autoComplete="one-time-code" required autoFocus maxLength={32} /></label>
        <button>{t("auth.mfa.submit")}</button>
      </form>
      <form action={logoutAction} style={{ textAlign: "center", marginTop: 10 }}><button className="sec">{t("auth.logout")}</button></form>
    </>
  );
}

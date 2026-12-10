import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { acceptInviteAction } from "@/app/auth-actions";

export default async function Invite({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ err?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={acceptInviteAction} className="card">
        <h1>{t("auth.invite.title")}</h1>
        <div className="mute small">{t("auth.invite.hint")}</div>
        <input type="hidden" name="token" value={token} />
        <label>{t("auth.name")}<input name="name" autoComplete="name" maxLength={120} /></label>
        <label>{t("auth.password")}<input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} /></label>
        <button>{t("auth.invite.submit")}</button>
      </form>
    </>
  );
}

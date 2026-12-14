import { getT } from "@/i18n/server";
import { Notice } from "@/lib/ui";
import { verifyEmailAction } from "@/app/auth-actions";

/** Onay bir düğmeyle yapılır (GET'te token tüketilmez: posta tarayıcıları/önizleyiciler bağlantıyı açabilir). */
export default async function Verify({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ err?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const { t } = await getT();
  return (
    <>
      <Notice msg={sp.err} kind="error" />
      <form action={verifyEmailAction} className="card">
        <h1>{t("auth.verify.title")}</h1>
        <input type="hidden" name="token" value={token} />
        <button>{t("auth.verify.submit")}</button>
      </form>
    </>
  );
}

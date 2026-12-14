import { requirePerm } from "@/lib/auth";
import { Notice, getFmt } from "@/lib/ui";

export default async function ExportPage({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  await requirePerm("accounting:export");
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
  return (
    <>
      <h1>{t("ex.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <form action="/api/export/datev" method="get" className="card row">
        <div><label>{t("ex.from")}</label><input type="date" name="from" defaultValue={first} required /></div>
        <div><label>{t("ex.to")}</label><input type="date" name="to" defaultValue={last} required /></div>
        <button type="submit">{t("ex.btn")}</button>
      </form>
      <p className="mute small">{t("ex.hint")}</p>
    </>
  );
}

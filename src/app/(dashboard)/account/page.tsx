import QRCode from "qrcode";
import { getContext } from "@/lib/auth";
import { prismaBase } from "@/modules/core/tenant-db";
import { can } from "@/modules/core/rbac";
import { Notice, getFmt } from "@/lib/ui";
import { otpauthUri } from "@/modules/auth/totp";
import { pendingMfaSecret } from "@/modules/auth/auth-service";
import { deletePasskeyAction, beginMfaAction, changePasswordAction, disableMfaAction, logoutAction, requireMfaAction, signOutOthersAction, switchTenantAction } from "@/app/auth-actions";
import { MfaSetup } from "./MfaSetup";
import { PasskeyAdd } from "./PasskeyAdd";
import { listPasskeys } from "@/modules/auth/passkey-service";
import { setFourEyesAction } from "@/app/actions";

export default async function Account({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string; need?: string }> }) {
  const sp = await searchParams;
  const { t } = await getFmt();
  const ctx = await getContext({ allowMfaGap: true });
  const [user, tenant, memberships] = await Promise.all([
    prismaBase.user.findFirst({ where: { id: ctx.userId } }),
    prismaBase.tenant.findFirst({ where: { id: ctx.tenantId }, select: { requireMfa: true, fourEyesCents: true } }),
    prismaBase.membership.findMany({ where: { userId: ctx.userId }, include: { tenant: { select: { id: true, name: true } } }, take: 50 }),
  ]);
  const passkeys = await listPasskeys(ctx.userId);
  const secret = user && !user.totpEnabled ? await pendingMfaSecret(user.id) : null;
  const qr = secret && user ? await QRCode.toString(otpauthUri(secret, user.email), { type: "svg", margin: 1 }) : null;
  return (
    <>
      <h1>{t("acc.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      {sp.need === "mfa" && <Notice msg={t("acc.needMfa")} kind="error" />}

      <div className="card" style={{ marginBottom: 14 }}>
        <b>{user?.email}</b>
        <form action={logoutAction} style={{ marginTop: 8 }}><button className="sec">{t("auth.logout")}</button></form>
      </div>

      <h2>{t("acc.passkey.title")}</h2>
      <div className="card" style={{ marginBottom: 14, display: "grid", gap: 10 }}>
        <div className="small mute">{t("acc.passkey.hint")}</div>
        {passkeys.map((p) => (
          <form key={p.id} action={deletePasskeyAction} style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="hidden" name="id" value={p.id} />
            <span>{p.name}</span><span className="small mute">{p.lastUsedAt ? t("acc.passkey.used", { d: p.lastUsedAt.toISOString().slice(0, 10) }) : t("acc.passkey.never")}</span>
            <button className="sec">{t("acc.passkey.remove")}</button>
          </form>
        ))}
        <PasskeyAdd label={t("acc.passkey.add")} namePlaceholder={t("acc.passkey.name")} failed={t("err.passkey_failed")} />
      </div>

      <h2>{t("acc.mfa.title")}</h2>
      <div className="card" style={{ marginBottom: 14, display: "grid", gap: 10 }}>
        {user?.totpEnabled ? (
          <>
            <div>{t("acc.mfa.on")}</div>
            <form action={disableMfaAction} style={{ display: "flex", gap: 6 }}>
              <input name="password" type="password" placeholder={t("auth.password")} required autoComplete="current-password" />
              <button className="sec">{t("acc.mfa.disable")}</button>
            </form>
          </>
        ) : secret && qr ? (
          <MfaSetup qrSvg={qr} secret={secret} labels={{ scan: t("acc.mfa.scan"), code: t("auth.mfa.code"), confirm: t("acc.mfa.confirm"), codes: t("acc.mfa.codes") }} />
        ) : (
          <>
            <div className="mute">{t("acc.mfa.off")}</div>
            <form action={beginMfaAction}><button>{t("acc.mfa.start")}</button></form>
          </>
        )}
      </div>

      <h2>{t("acc.pw.title")}</h2>
      <form action={changePasswordAction} className="card" style={{ display: "grid", gap: 8, maxWidth: 420, marginBottom: 14 }}>
        <input name="current" type="password" placeholder={t("acc.pw.current")} required autoComplete="current-password" />
        <input name="next" type="password" placeholder={t("acc.pw.new")} required minLength={10} maxLength={128} autoComplete="new-password" />
        <span className="small mute">{t("auth.password.hint")}</span>
        <button>{t("acc.pw.title")}</button>
      </form>

      <div className="card" style={{ marginBottom: 14 }}>
        <form action={signOutOthersAction}><button className="sec">{t("acc.sessions.out")}</button></form>
      </div>

      {memberships.length > 1 && (
        <form action={switchTenantAction} className="card" style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <select name="tenantId" defaultValue={ctx.tenantId}>{memberships.map((m) => <option key={m.tenantId} value={m.tenantId}>{m.tenant.name}</option>)}</select>
          <button>{t("acc.tenant.switch")}</button>
        </form>
      )}

      {can(ctx, "team:manage") && (
        <div className="card" style={{ marginBottom: 14 }}>
          <b>{t("acc.fe.title")}</b>
          <div className="mute small" style={{ margin: "6px 0 10px" }}>{t("acc.fe.hint")}</div>
          <form action={setFourEyesAction} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input name="euros" inputMode="decimal" placeholder={t("acc.fe.label")} defaultValue={tenant?.fourEyesCents != null ? String(tenant.fourEyesCents / 100) : ""} style={{ width: 180 }} aria-label={t("acc.fe.label")} />
            <button>{t("acc.fe.save")}</button>
          </form>
        </div>
      )}

      {can(ctx, "team:manage") && (
        <div className="card">
          <b>{t("acc.require.title")}</b>
          <div className="mute small" style={{ margin: "6px 0 10px" }}>{t("acc.require.hint")}</div>
          <form action={requireMfaAction}>
            <input type="hidden" name="value" value={tenant?.requireMfa ? "0" : "1"} />
            <button className={tenant?.requireMfa ? "sec" : ""}>{tenant?.requireMfa ? t("acc.require.on") : t("acc.require.off")}</button>
          </form>
        </div>
      )}
    </>
  );
}

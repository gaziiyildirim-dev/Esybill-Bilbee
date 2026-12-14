"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prismaBase } from "@/modules/core/tenant-db";
import { AppError } from "@/modules/core/errors";
import { allowShared } from "@/modules/core/rate-limit";
import { can } from "@/modules/core/rbac";
import { errorText } from "@/i18n/translate";
import { getT } from "@/i18n/server";
import { emailSender } from "@/lib/deps";
import { SESSION_COOKIE, getContext } from "@/lib/auth";
import {
  acceptInvitation, beginMfaEnrollment, changePassword, completePasswordReset, confirmEmailVerification, confirmMfaEnrollment, requestEmailVerification, createSession, destroyOtherSessions, destroySession,
  disableMfa, login, registerAccount, requestPasswordReset, setTenantRequireMfa, switchTenant, verifyMfa,
} from "@/modules/auth/auth-service";
import { startSso } from "@/modules/auth/sso-service";
import { ssoRedirectUri } from "@/lib/origin";
import { deletePasskey } from "@/modules/auth/passkey-service";

const go = (path: string, kind: "msg" | "err", text: string): never => redirect(`${path}?${kind}=${encodeURIComponent(text)}`);
const str = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v.trim() : ""; };
const raw = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; }; // parolalar kırpılmaz
const isRedirect = (e: unknown) => (e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT") ?? false;

async function clientInfo() {
  const h = await headers();
  // Not: X-Forwarded-For yalnızca güvenilir ters vekil arkasında doğrudur.
  return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown", userAgent: h.get("user-agent") ?? undefined, host: h.get("host") ?? "" };
}
async function setSessionCookie(token: string, maxAge: number) {
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge });
}
const limited = async (key: string, max: number, windowMs: number) => { if (!(await allowShared(key, max, windowMs))) throw new AppError("rate_limited"); };
async function guard(path: string, fn: () => Promise<void>) {
  const { t } = await getT();
  try { await fn(); } catch (e) { if (isRedirect(e)) throw e; return go(path, "err", errorText(e, t)); }
}

export async function loginAction(fd: FormData) {
  await guard("/login", async () => {
    const ci = await clientInfo(), email = str(fd, "email").toLowerCase();
    await limited(`login:ip:${ci.ip}`, 40, 15 * 60_000);
    await limited(`login:em:${email}`, 15, 15 * 60_000);
    const r = await login({ email, password: raw(fd, "password"), ip: ci.ip, userAgent: ci.userAgent });
    await setSessionCookie(r.token, r.maxAgeSec);
    redirect(r.mfaRequired ? "/login/mfa" : "/");
  });
}
export async function mfaLoginAction(fd: FormData) {
  await guard("/login/mfa", async () => {
    const tok = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!tok) throw new AppError("session_invalid");
    await limited(`mfa:${(await clientInfo()).ip}`, 30, 15 * 60_000);
    await verifyMfa({ sessionToken: tok, code: str(fd, "code") });
    redirect("/");
  });
}
export async function logoutAction() {
  const c = await cookies();
  await destroySession(c.get(SESSION_COOKIE)?.value);
  c.delete(SESSION_COOKIE);
  redirect("/login");
}
async function sendVerificationMail(userId: string, host: string) {
  const { t } = await getT();
  try {
    const r = await requestEmailVerification(userId);
    if (!r) return;
    const base = process.env.APP_URL ?? `https://${host}`;
    await emailSender.send({ to: r.email, subject: t("auth.verify.mail.subject"), text: t("auth.verify.mail.body", { link: `${base}/verify/${r.token}` }) });
  } catch (e) { if (e instanceof AppError) throw e; console.error("verify mail failed", String(e)); }
}
export async function registerAction(fd: FormData) {
  await guard("/register", async () => {
    if (process.env.DISABLE_SIGNUP === "1") throw new AppError("signup_disabled");
    const ci = await clientInfo();
    await limited(`reg:${ci.ip}`, 10, 60 * 60_000);
    const r = await registerAccount({ email: str(fd, "email"), password: raw(fd, "password"), name: str(fd, "name"), companyName: str(fd, "company") });
    await sendVerificationMail(r.userId, ci.host); // başarısızlık kaydı engellemez; oturumdan yeniden istenebilir
    const s = await createSession({ userId: r.userId, tenantId: r.tenantId, mfaOk: true, ip: ci.ip, userAgent: ci.userAgent });
    await setSessionCookie(s.token, s.maxAgeSec);
    redirect("/");
  });
}
export async function forgotAction(fd: FormData) {
  const { t } = await getT();
  const ci = await clientInfo();
  try {
    await limited(`forgot:${ci.ip}`, 10, 60 * 60_000);
    const r = await requestPasswordReset(str(fd, "email"));
    if (r) {
      const base = process.env.APP_URL ?? `https://${ci.host}`;
      try { await emailSender.send({ to: r.email, subject: t("auth.reset.mail.subject"), text: t("auth.reset.mail.body", { link: `${base}/reset/${r.token}` }) }); }
      catch (e) { console.error("reset mail failed", String(e)); } // Hesap varlığını sızdırmamak için aynı yanıt
    }
  } catch (e) { if (e instanceof AppError) return go("/forgot", "err", errorText(e, t)); throw e; }
  go("/forgot", "msg", t("auth.forgot.sent"));
}
export async function resetAction(fd: FormData) {
  const tok = str(fd, "token");
  await guard(`/reset/${encodeURIComponent(tok)}`, async () => {
    await limited(`reset:${(await clientInfo()).ip}`, 20, 60 * 60_000);
    await completePasswordReset({ token: tok, password: raw(fd, "password") });
  });
  const { t } = await getT();
  go("/login", "msg", t("m.resetDone"));
}
export async function acceptInviteAction(fd: FormData) {
  const tok = str(fd, "token");
  await guard(`/invite/${encodeURIComponent(tok)}`, async () => {
    const ci = await clientInfo();
    await limited(`invite:${ci.ip}`, 20, 60 * 60_000);
    const r = await acceptInvitation({ token: tok, password: raw(fd, "password"), name: str(fd, "name") });
    const u = await prismaBase.user.findFirst({ where: { id: r.userId } });
    const s = await createSession({ userId: r.userId, tenantId: r.tenantId, mfaOk: !u?.totpEnabled, ip: ci.ip, userAgent: ci.userAgent });
    await setSessionCookie(s.token, s.maxAgeSec);
    redirect(u?.totpEnabled ? "/login/mfa" : "/");
  });
}

// ───────── Konto (giriş yapmış) ─────────
const ACC = "/account";
async function acc(fn: (ctx: Awaited<ReturnType<typeof getContext>>) => Promise<string | void>) {
  const ctx = await getContext({ allowMfaGap: true });
  const { t } = await getT();
  let msg: string | void;
  try { msg = await fn(ctx); } catch (e) { if (isRedirect(e)) throw e; return go(ACC, "err", errorText(e, t)); }
  if (msg) go(ACC, "msg", msg);
  redirect(ACC);
}
export async function changePasswordAction(fd: FormData) {
  const { t } = await getT();
  return acc(async (c) => { await changePassword({ userId: c.userId, current: raw(fd, "current"), next: raw(fd, "next"), keepSessionHash: c.sessionHash }); return t("m.pwChanged"); });
}
export async function beginMfaAction() { return acc(async (c) => { await beginMfaEnrollment(c.userId); }); }
export interface MfaConfirmState { codes?: string[]; error?: string }
/** useActionState ile çağrılır: kurtarma kodları URL/çerezden değil doğrudan yanıttan gösterilir (bir kez). */
export async function confirmMfaAction(_prev: MfaConfirmState, fd: FormData): Promise<MfaConfirmState> {
  const ctx = await getContext({ allowMfaGap: true });
  const { t } = await getT();
  try {
    await limited(`mfaenroll:${ctx.userId}`, 15, 15 * 60_000);
    const r = await confirmMfaEnrollment({ userId: ctx.userId, code: str(fd, "code"), keepSessionHash: ctx.sessionHash });
    return { codes: r.recoveryCodes };
  } catch (e) { return { error: errorText(e, t) }; }
}
export async function disableMfaAction(fd: FormData) {
  const { t } = await getT();
  return acc(async (c) => { await disableMfa({ userId: c.userId, password: raw(fd, "password"), keepSessionHash: c.sessionHash }); return t("m.mfaOff"); });
}
export async function signOutOthersAction() {
  const { t } = await getT();
  return acc(async (c) => { await destroyOtherSessions(c.userId, c.sessionHash); return t("m.sessionsOut"); });
}
export async function requireMfaAction(fd: FormData) {
  const { t } = await getT();
  return acc(async (c) => {
    if (!can(c, "team:manage")) throw new AppError("no_access");
    await setTenantRequireMfa({ tenantId: c.tenantId, actorId: c.userId, value: str(fd, "value") === "1" });
    return t("m.requireMfaSet");
  });
}
export async function switchTenantAction(fd: FormData) {
  return acc(async (c) => {
    const tok = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!tok) throw new AppError("session_invalid");
    await switchTenant({ sessionToken: tok, userId: c.userId, tenantId: str(fd, "tenantId") });
  });
}

// ───────── E-posta doğrulama ─────────
export async function verifyEmailAction(fd: FormData) {
  const tok = str(fd, "token");
  await guard(`/verify/${encodeURIComponent(tok)}`, async () => {
    await limited(`verify:${(await clientInfo()).ip}`, 20, 60 * 60_000);
    await confirmEmailVerification(tok);
  });
  const { t } = await getT();
  go("/", "msg", t("m.emailVerified"));
}
export async function resendVerificationAction() {
  return acc(async (c) => {
    const { t } = await getT();
    await limited(`verify-resend:${c.userId}`, 5, 60 * 60_000);
    await sendVerificationMail(c.userId, (await clientInfo()).host);
    return t("auth.verify.sent");
  });
}
export async function deletePasskeyAction(fd: FormData) {
  return acc(async (c) => { const { t } = await getT(); await deletePasskey({ userId: c.userId, id: str(fd, "id") }); return t("m.passkeyRemoved"); });
}

export async function ssoStartAction(fd: FormData) {
  let url = "";
  await guard("/login/sso", async () => {
    await limited(`sso-start:${(await clientInfo()).ip}`, 20, 60 * 60_000);
    url = (await startSso({ email: str(fd, "email"), redirectUri: await ssoRedirectUri() })).url;
  });
  redirect(url);
}

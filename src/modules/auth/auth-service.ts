import { createHash, randomBytes } from "node:crypto";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { decryptJson, encryptJson } from "../core/crypto";
import { registerTenant } from "../core/tenant-service";
import { hashPassword, passwordProblem, verifyPassword } from "./password";
import { newSecret, otpauthUri, verifyTotp } from "./totp";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");
export const SESSION_DAYS = 14, IDLE_HOURS = 24, LOCK_AFTER = 5, LOCK_MIN = 15;
const normEmail = (e: string) => e.trim().toLowerCase();
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254;

function checkPassword(pw: string, email: string) {
  const p = passwordProblem(pw, email);
  if (p) throw new AppError(`password_${p}`);
}

/** Güvenlik olayını kullanıcının firmalarının denetim zincirine yazar (kullanıcı birden çok firmada olabilir). */
async function auditUser(userId: string, action: string, payload: Record<string, unknown> = {}) {
  const ms = await prismaBase.membership.findMany({ where: { userId }, select: { tenantId: true }, take: 20 });
  for (const m of ms) await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: m.tenantId, actorId: userId, action, entity: "User", entityId: userId, payload: payload as never }); });
}

// ───────── Oturum ─────────
export async function createSession(a: { userId: string; tenantId?: string | null; mfaOk: boolean; ip?: string; userAgent?: string; ssoTenantId?: string; now?: Date }) {
  const now = a.now ?? new Date(), raw = token();
  let tenantId = a.tenantId ?? null;
  if (!tenantId) tenantId = (await prismaBase.membership.findFirst({ where: { userId: a.userId }, orderBy: { id: "asc" }, select: { tenantId: true } }))?.tenantId ?? null;
  await prismaBase.session.create({ data: { userId: a.userId, tenantId, tokenHash: sha(raw), mfaOk: a.mfaOk, expiresAt: new Date(now.getTime() + SESSION_DAYS * 86400000), lastSeenAt: now, ssoTenantId: a.ssoTenantId ?? null, ip: a.ip?.slice(0, 64), userAgent: a.userAgent?.slice(0, 200) } });
  return { token: raw, maxAgeSec: SESSION_DAYS * 86400 };
}

/** Çerezdeki ham token → geçerli oturum (süre dolmamış, boşta kalma aşılmamış). 5 dakikada bir lastSeenAt günceller. */
export async function resolveSession(raw: string | undefined | null, now = new Date()) {
  if (!raw || raw.length < 20 || raw.length > 100) return null;
  const s = await prismaBase.session.findFirst({ where: { tokenHash: sha(raw) } });
  if (!s) return null;
  if (s.expiresAt <= now || now.getTime() - s.lastSeenAt.getTime() > IDLE_HOURS * 3600000) {
    await prismaBase.session.deleteMany({ where: { id: s.id } });
    return null;
  }
  if (now.getTime() - s.lastSeenAt.getTime() > 5 * 60000) await prismaBase.session.updateMany({ where: { id: s.id }, data: { lastSeenAt: now } });
  return s;
}
export const destroySession = (raw: string | undefined | null) => (raw ? prismaBase.session.deleteMany({ where: { tokenHash: sha(raw) } }) : Promise.resolve());
export const destroyOtherSessions = (userId: string, keepTokenHash?: string) => prismaBase.session.deleteMany({ where: { userId, ...(keepTokenHash ? { tokenHash: { not: keepTokenHash } } : {}) } });
export const sessionHash = sha;

// ───────── Kayıt / giriş ─────────
export async function registerAccount(a: { email: string; password: string; name?: string; companyName: string; country?: string }) {
  const email = normEmail(a.email);
  if (!emailOk(email)) throw new AppError("email_invalid");
  checkPassword(a.password, email);
  if (a.companyName.trim().length < 2) throw new AppError("company_name");
  if (await prismaBase.user.findFirst({ where: { email } })) throw new AppError("email_taken");
  const authId = `local:${randomBytes(12).toString("hex")}`;
  const passwordHash = await hashPassword(a.password);
  const r = await registerTenant({ authId, email, userName: a.name?.trim() || undefined, companyName: a.companyName.trim(), country: (a.country ?? "DE").toUpperCase() });
  await prismaBase.user.updateMany({ where: { id: r.userId }, data: { passwordHash, passwordChangedAt: new Date() } });
  return r;
}

/** Giriş. Hata mesajı hesabın var olup olmadığını sızdırmaz; 5 başarısız denemede 15 dk kilit. MFA açıksa oturum mfaOk=false başlar. */
export async function login(a: { email: string; password: string; ip?: string; userAgent?: string; now?: Date }) {
  const now = a.now ?? new Date(), email = normEmail(a.email);
  const u = emailOk(email) ? await prismaBase.user.findFirst({ where: { email } }) : null;
  const okPw = await verifyPassword(a.password, u?.passwordHash); // kullanıcı yoksa da aynı maliyet
  if (u?.lockedUntil && u.lockedUntil > now) throw new AppError("login_locked", { minutes: Math.max(1, Math.ceil((u.lockedUntil.getTime() - now.getTime()) / 60000)) });
  if (!u || !okPw) {
    if (u) await registerFailure(u.id, u.failedLogins, now);
    throw new AppError("login_failed");
  }
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { failedLogins: 0, lockedUntil: null } });
  const s = await createSession({ userId: u.id, mfaOk: !u.totpEnabled, ip: a.ip, userAgent: a.userAgent, now });
  return { ...s, mfaRequired: u.totpEnabled };
}
async function registerFailure(userId: string, failed: number, now: Date) {
  const n = failed + 1;
  const lock = n >= LOCK_AFTER;
  await prismaBase.user.updateMany({ where: { id: userId }, data: { failedLogins: lock ? 0 : n, lockedUntil: lock ? new Date(now.getTime() + LOCK_MIN * 60000) : null } });
  if (lock) await auditUser(userId, "auth.locked", { minutes: LOCK_MIN });
}

/** 2. adım: TOTP veya kurtarma kodu. Yanlış denemeler aynı kilit sayacına sayılır (6 haneli kod kaba kuvvetle denenemez). */
export async function verifyMfa(a: { sessionToken: string; code: string; now?: Date }) {
  const now = a.now ?? new Date();
  const s = await prismaBase.session.findFirst({ where: { tokenHash: sha(a.sessionToken), mfaOk: false, expiresAt: { gt: now } } });
  if (!s) throw new AppError("session_invalid");
  const u = await prismaBase.user.findFirst({ where: { id: s.userId } });
  if (!u?.totpEnabled || !u.totpSecretEnc) throw new AppError("session_invalid");
  if (u.lockedUntil && u.lockedUntil > now) throw new AppError("login_locked", { minutes: Math.max(1, Math.ceil((u.lockedUntil.getTime() - now.getTime()) / 60000)) });
  const secret = decryptJson<string>(u.totpSecretEnc);
  const step = verifyTotp(secret, a.code, now.getTime(), u.totpLastStep);
  let ok = false;
  if (step !== null) {
    // Atomik talep: aynı adımı iki istek kullanamaz.
    const c = await prismaBase.user.updateMany({ where: { id: u.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } });
    ok = c.count === 1;
  } else {
    const h = sha(a.code.trim().toLowerCase().replace(/\s/g, ""));
    const list = (u.recoveryHashes as string[] | null) ?? [];
    if (list.includes(h)) {
      const c = await prismaBase.user.updateMany({ where: { id: u.id, recoveryHashes: { equals: list as never } }, data: { recoveryHashes: list.filter((x) => x !== h) as never } });
      ok = c.count === 1;
      if (ok) await auditUser(u.id, "auth.recovery_used", { left: list.length - 1 });
    }
  }
  if (!ok) { await registerFailure(u.id, u.failedLogins, now); throw new AppError("mfa_failed"); }
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { failedLogins: 0, lockedUntil: null } });
  await prismaBase.session.updateMany({ where: { id: s.id }, data: { mfaOk: true } });
}

// ───────── MFA kurulumu ─────────
const recoveryCode = () => { const b = randomBytes(10).toString("hex"); return `${b.slice(0, 5)}-${b.slice(5, 10)}-${b.slice(10, 15)}`; };

/** Kurulum başlat: yeni gizli anahtar saklanır ama totpEnabled=false kalır (onay gelene dek giriş etkilenmez). */
export async function beginMfaEnrollment(userId: string) {
  const u = await prismaBase.user.findFirst({ where: { id: userId } });
  if (!u) throw new AppError("not_found");
  if (u.totpEnabled) throw new AppError("mfa_already");
  const secret = newSecret();
  await prismaBase.user.updateMany({ where: { id: userId }, data: { totpSecretEnc: encryptJson(secret) as never, totpLastStep: null } });
  return { secret, uri: otpauthUri(secret, u.email) };
}
/** Onay: geçerli kod → MFA açılır, 8 kurtarma kodu ÜRETİLİR (yalnızca bir kez gösterilir; DB'de hash). Diğer oturumlar kapanır. */
export async function confirmMfaEnrollment(a: { userId: string; code: string; keepSessionHash?: string; now?: Date }) {
  const now = a.now ?? new Date();
  const u = await prismaBase.user.findFirst({ where: { id: a.userId } });
  if (!u?.totpSecretEnc || u.totpEnabled) throw new AppError("mfa_already");
  const step = verifyTotp(decryptJson<string>(u.totpSecretEnc), a.code, now.getTime(), u.totpLastStep);
  if (step === null) throw new AppError("mfa_failed");
  const codes = Array.from({ length: 8 }, recoveryCode);
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { totpEnabled: true, totpLastStep: step, recoveryHashes: codes.map((c) => sha(c)) as never } });
  await destroyOtherSessions(u.id, a.keepSessionHash);
  await auditUser(u.id, "auth.mfa.enable");
  return { recoveryCodes: codes };
}
/** MFA kapatma: parola gerekir; firma MFA'yı zorunlu kılıyorsa kapatılamaz. */
export async function disableMfa(a: { userId: string; password: string; keepSessionHash?: string }) {
  const u = await prismaBase.user.findFirst({ where: { id: a.userId } });
  if (!u || !(await verifyPassword(a.password, u.passwordHash))) throw new AppError("login_failed");
  const forced = await prismaBase.membership.findFirst({ where: { userId: u.id, tenant: { requireMfa: true } } });
  if (forced) throw new AppError("mfa_required_by_tenant");
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { totpEnabled: false, totpSecretEnc: null, totpLastStep: null, recoveryHashes: null as never } });
  await destroyOtherSessions(u.id, a.keepSessionHash);
  await auditUser(u.id, "auth.mfa.disable");
}

// ───────── Parola ─────────
export async function changePassword(a: { userId: string; current: string; next: string; keepSessionHash?: string }) {
  const u = await prismaBase.user.findFirst({ where: { id: a.userId } });
  if (!u || !(await verifyPassword(a.current, u.passwordHash))) throw new AppError("login_failed");
  checkPassword(a.next, u.email);
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { passwordHash: await hashPassword(a.next), passwordChangedAt: new Date() } });
  await destroyOtherSessions(u.id, a.keepSessionHash);
  await auditUser(u.id, "auth.password.change");
}

/** Sıfırlama isteği: hesap var/yok aynı yanıt. Ham token yalnızca döner (çağıran e-postalar); DB'de hash, 1 saat. */
export async function requestPasswordReset(emailRaw: string, now = new Date()): Promise<{ token: string; email: string; userId: string } | null> {
  const email = normEmail(emailRaw);
  const u = emailOk(email) ? await prismaBase.user.findFirst({ where: { email } }) : null;
  if (!u) return null;
  const raw = token();
  await prismaBase.passwordReset.create({ data: { userId: u.id, tokenHash: sha(raw), expiresAt: new Date(now.getTime() + 3600000) } });
  return { token: raw, email: u.email, userId: u.id };
}
/** Sıfırlama: token tek kullanımlık (atomik); tüm oturumlar kapanır; e-posta sahipliği kanıtlandığı için emailVerifiedAt set edilir. MFA açık kalır. */
export async function completePasswordReset(a: { token: string; password: string; now?: Date }) {
  const now = a.now ?? new Date();
  const r = await prismaBase.passwordReset.findFirst({ where: { tokenHash: sha(a.token), usedAt: null, expiresAt: { gt: now } } });
  if (!r) throw new AppError("token_invalid");
  const u = await prismaBase.user.findFirst({ where: { id: r.userId } });
  if (!u) throw new AppError("token_invalid");
  checkPassword(a.password, u.email);
  const c = await prismaBase.passwordReset.updateMany({ where: { id: r.id, usedAt: null }, data: { usedAt: now } });
  if (c.count !== 1) throw new AppError("token_invalid");
  await prismaBase.user.updateMany({ where: { id: u.id }, data: { passwordHash: await hashPassword(a.password), passwordChangedAt: now, emailVerifiedAt: now, failedLogins: 0, lockedUntil: null } });
  await destroyOtherSessions(u.id);
  await auditUser(u.id, "auth.password.reset");
}

// ───────── Davet kabulü ─────────
/**
 * Davet token'ı e-posta sahipliğini kanıtlar.
 *  - Hesap yok → parola ile oluşturulur.
 *  - Hesap var ve e-postası DOĞRULANMIŞ → mevcut parola gerekir (başkası ele geçiremez).
 *  - Hesap var ama doğrulanmamış (kayıtta e-posta doğrulaması yok; "ön kayıt/squatting" riski) → token sahibi gerçek sahip kabul edilir:
 *    parola yenilenir, MFA kapatılır, eski oturumlar silinir.
 */
export async function acceptInvitation(a: { token: string; password: string; name?: string; now?: Date }) {
  const now = a.now ?? new Date();
  const inv = await prismaBase.invitation.findFirst({ where: { tokenHash: sha(a.token), acceptedAt: null, expiresAt: { gt: now } } as never });
  if (!inv) throw new AppError("token_invalid");
  const email = normEmail(inv.email);
  let u = await prismaBase.user.findFirst({ where: { email } });
  if (!u) {
    checkPassword(a.password, email);
    u = await prismaBase.user.create({ data: { email, name: a.name?.trim() || null, authId: `local:${randomBytes(12).toString("hex")}`, passwordHash: await hashPassword(a.password), emailVerifiedAt: now, passwordChangedAt: now } });
  } else if (u.emailVerifiedAt) {
    if (!(await verifyPassword(a.password, u.passwordHash))) throw new AppError("login_failed");
  } else {
    checkPassword(a.password, email);
    await prismaBase.user.updateMany({ where: { id: u.id }, data: { passwordHash: await hashPassword(a.password), emailVerifiedAt: now, passwordChangedAt: now, totpEnabled: false, totpSecretEnc: null, recoveryHashes: null as never, failedLogins: 0, lockedUntil: null } });
    await destroyOtherSessions(u.id);
  }
  const claimed = await prismaBase.invitation.updateMany({ where: { id: inv.id, acceptedAt: null } as never, data: { acceptedAt: now } as never });
  if (claimed.count !== 1) throw new AppError("token_invalid");
  await prismaBase.membership.upsert({ where: { tenantId_userId: { tenantId: inv.tenantId, userId: u.id } }, update: {}, create: { tenantId: inv.tenantId, userId: u.id, role: inv.role } });
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: inv.tenantId, actorId: u!.id, action: "team.invite.accept", entity: "Invitation", entityId: inv.id, payload: { role: inv.role } }); });
  return { userId: u.id, tenantId: inv.tenantId };
}

// ───────── Firma politikası / geçiş ─────────
export async function setTenantRequireMfa(a: { tenantId: string; actorId: string; value: boolean }) {
  if (a.value) {
    const actor = await prismaBase.user.findFirst({ where: { id: a.actorId } });
    if (!actor?.totpEnabled) throw new AppError("mfa_enable_first"); // kendini dışarıda bırakma
  }
  await prismaBase.tenant.updateMany({ where: { id: a.tenantId }, data: { requireMfa: a.value } });
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "tenant.requireMfa", entity: "Tenant", entityId: a.tenantId, payload: { value: a.value } }); });
}
export async function switchTenant(a: { sessionToken: string; userId: string; tenantId: string }) {
  const m = await prismaBase.membership.findFirst({ where: { userId: a.userId, tenantId: a.tenantId } });
  if (!m) throw new AppError("no_access");
  const cur = await prismaBase.session.findFirst({ where: { tokenHash: sha(a.sessionToken), userId: a.userId } });
  if (cur?.ssoTenantId && cur.ssoTenantId !== a.tenantId) throw new AppError("no_access"); // SSO oturumu başka firmaya geçemez
  await prismaBase.session.updateMany({ where: { tokenHash: sha(a.sessionToken), userId: a.userId }, data: { tenantId: a.tenantId } });
}

/** Sayfa (sunucu bileşeni) için: bekleyen, onaylanmamış TOTP kurulumunun gizli anahtarı. "use server" dosyasına KONMAZ (istemciden çağrılabilir olurdu). */
export async function pendingMfaSecret(userId: string): Promise<string | null> {
  const u = await prismaBase.user.findFirst({ where: { id: userId } });
  return u?.totpSecretEnc && !u.totpEnabled ? decryptJson<string>(u.totpSecretEnc) : null;
}

// ───────── E-posta doğrulama ─────────
const VERIFY_TTL_MS = 48 * 3600_000, VERIFY_MIN_GAP_MS = 60_000;
/** Doğrulama isteği: zaten doğrulanmışsa null. Son istekten 60 sn geçmeden yenisi üretilmez (posta bombası/maliyet). Önceki açık token'lar geçersiz kılınır. */
export async function requestEmailVerification(userId: string, now = new Date()): Promise<{ token: string; email: string } | null> {
  const u = await prismaBase.user.findFirst({ where: { id: userId } });
  if (!u || u.emailVerifiedAt) return null;
  const last = await prismaBase.emailVerification.findFirst({ where: { userId, usedAt: null }, orderBy: { createdAt: "desc" } });
  if (last && now.getTime() - last.createdAt.getTime() < VERIFY_MIN_GAP_MS) throw new AppError("verify_wait");
  await prismaBase.emailVerification.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
  const raw = token();
  await prismaBase.emailVerification.create({ data: { userId, email: u.email, tokenHash: sha(raw), createdAt: now, expiresAt: new Date(now.getTime() + VERIFY_TTL_MS) } });
  return { token: raw, email: u.email };
}
/** Onay: token atomik tüketilir; adres hâlâ aynı olmalı. Başarılıysa emailVerifiedAt set. */
export async function confirmEmailVerification(rawToken: string, now = new Date()): Promise<{ userId: string }> {
  const v = await prismaBase.emailVerification.findFirst({ where: { tokenHash: sha(rawToken), usedAt: null, expiresAt: { gt: now } } as never });
  if (!v) throw new AppError("token_invalid");
  const u = await prismaBase.user.findFirst({ where: { id: v.userId } });
  if (!u || u.email !== v.email) throw new AppError("token_invalid");
  const claimed = await prismaBase.emailVerification.updateMany({ where: { id: v.id, usedAt: null } as never, data: { usedAt: now } as never });
  if (claimed.count !== 1) throw new AppError("token_invalid");
  await prismaBase.user.updateMany({ where: { id: u.id, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
  await auditUser(u.id, "auth.email.verified");
  return { userId: u.id };
}
export async function isEmailVerified(userId: string): Promise<boolean> {
  const u = await prismaBase.user.findFirst({ where: { id: userId } });
  return !!u?.emailVerifiedAt;
}
/** Dış etkili/kötüye kullanıma açık işlemler (müşteriye e-posta, API anahtarı, webhook) için kapı. */
export async function assertEmailVerified(userId: string) {
  if (!(await isEmailVerified(userId))) throw new AppError("email_unverified");
}

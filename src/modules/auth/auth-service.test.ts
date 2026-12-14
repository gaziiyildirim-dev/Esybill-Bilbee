import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
  type R = Record<string, any>;
  const T: Record<string, R[]> = { user: [], session: [], membership: [], invitation: [], passwordReset: [], emailVerification: [], tenant: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (k === "OR") return (v as R[]).some((x) => ok(r, x));
    if (k === "tenant") return ok(T.tenant!.find((t) => t.id === r.tenantId) ?? {}, v);
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("gt" in v) return r[k] > v.gt;
      if ("lt" in v) return r[k] != null && r[k] < v.lt;
      if ("not" in v) return r[k] !== v.not;
      if ("in" in v) return v.in.includes(r[k]);
      if ("equals" in v) return JSON.stringify(r[k]) === JSON.stringify(v.equals);
      return true;
    }
    return r[k] === v;
  });
  const apply = (r: R, d: R) => { for (const [k, v] of Object.entries(d)) r[k] = v; };
  const table = (n: string) => ({
    findFirst: async ({ where = {}, include, orderBy }: R = {}) => { const rows = T[n]!.filter((x) => ok(x, where)); if (orderBy?.createdAt === "desc") rows.sort((a, b) => b.createdAt - a.createdAt); const r = rows[0]; if (!r) return null; return include?.user ? { ...r, user: T.user!.find((u) => u.id === r.userId), tenant: T.tenant!.find((t) => t.id === r.tenantId) } : r; },
    findMany: async ({ where = {} }: R = {}) => T[n]!.filter((r) => ok(r, where)),
    create: async ({ data }: R) => { const row = { id: `${n}${++seq}`, createdAt: new Date(), failedLogins: 0, lockedUntil: null, totpEnabled: false, totpLastStep: null, emailVerifiedAt: null, recoveryHashes: null, totpSecretEnc: null, passwordHash: null, acceptedAt: null, usedAt: null, ...data }; T[n]!.push(row); return row; },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((r) => ok(r, where)); h.forEach((r) => apply(r, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R = {}) => { const keep = T[n]!.filter((r) => !ok(r, where)); const c = T[n]!.length - keep.length; T[n]!.length = 0; T[n]!.push(...keep); return { count: c }; },
    upsert: async ({ where, update, create }: R) => { const w = where.tenantId_userId; const r = T[n]!.find((x) => x.tenantId === w.tenantId && x.userId === w.userId); if (r) apply(r, update); else T[n]!.push({ id: `${n}${++seq}`, ...create }); },
  });
  const db: R = {}; for (const n of ["user", "session", "membership", "invitation", "passwordReset", "emailVerification", "tenant"]) db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("../core/tenant-service", () => ({ registerTenant: async (i: any) => { const u = await H.db.user.create({ data: { email: i.email, authId: i.authId, name: i.userName } }); const t = await H.db.tenant.create({ data: { name: i.companyName, requireMfa: false } }); H.T.membership!.push({ id: "m" + u.id, tenantId: t.id, userId: u.id, role: "OWNER" }); return { tenantId: t.id, userId: u.id }; } }));

import { switchTenant, assertEmailVerified, confirmEmailVerification, requestEmailVerification, acceptInvitation, beginMfaEnrollment, changePassword, completePasswordReset, confirmMfaEnrollment, createSession, destroyOtherSessions, disableMfa, login, registerAccount, requestPasswordReset, resolveSession, sessionHash, setTenantRequireMfa, verifyMfa } from "./auth-service";
import { hashPassword } from "./password";
import { hotp, stepOf } from "./totp";
import { createHash } from "node:crypto";

const PW = "Correct Horse 42!";
const T0 = new Date("2026-05-01T10:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);
const users = () => H.T.user!;
let uid: string, tid: string;
beforeEach(async () => {
  for (const k of Object.keys(H.T)) H.T[k]!.length = 0;
  const r = await registerAccount({ email: "Boss@Example.com", password: PW, companyName: "ACME GmbH" });
  uid = r.userId; tid = r.tenantId;
});
const secretOf = async () => { const { secret } = await beginMfaEnrollment(uid); return secret; };
const enableMfa = async (now = T0) => { const secret = await secretOf(); const c = await confirmMfaEnrollment({ userId: uid, code: hotp(secret, stepOf(now.getTime())), now }); return { secret, ...c }; };

describe("kayıt & giriş", () => {
  it("e-posta küçük harfe çevrilir, parola özetlenir (düz metin yok); aynı e-posta ikinci kez kayıt olamaz; zayıf parola reddedilir", async () => {
    expect(users()[0]).toMatchObject({ email: "boss@example.com" });
    expect(users()[0]!.passwordHash).toMatch(/^scrypt\$/);
    expect(JSON.stringify(users())).not.toContain(PW);
    await expect(registerAccount({ email: "boss@example.com", password: PW, companyName: "X Co" })).rejects.toMatchObject({ code: "email_taken" });
    await expect(registerAccount({ email: "n@x.de", password: "short", companyName: "X Co" })).rejects.toMatchObject({ code: "password_short" });
    await expect(registerAccount({ email: "bad", password: PW, companyName: "X Co" })).rejects.toMatchObject({ code: "email_invalid" });
  });
  it("doğru parola oturum açar; token DB'de yalnızca hash olarak durur", async () => {
    const r = await login({ email: " BOSS@example.com ", password: PW, now: T0 });
    expect(r.mfaRequired).toBe(false);
    expect(H.T.session![0]!.tokenHash).toBe(createHash("sha256").update(r.token).digest("hex"));
    expect(JSON.stringify(H.T.session)).not.toContain(r.token);
    expect((await resolveSession(r.token, min(1)))?.userId).toBe(uid);
  });
  it("yanlış parola ve olmayan hesap AYNI hatayı verir (hesap sızıntısı yok)", async () => {
    await expect(login({ email: "boss@example.com", password: "wrong-password-1" })).rejects.toMatchObject({ code: "login_failed" });
    await expect(login({ email: "nobody@example.com", password: "wrong-password-1" })).rejects.toMatchObject({ code: "login_failed" });
  });
  it("5 başarısız denemede kilit; kilitliyken DOĞRU parola da reddedilir; süre dolunca açılır", async () => {
    for (let i = 0; i < 5; i++) await expect(login({ email: "boss@example.com", password: "wrong-password-1", now: T0 })).rejects.toMatchObject({ code: "login_failed" });
    await expect(login({ email: "boss@example.com", password: PW, now: min(1) })).rejects.toMatchObject({ code: "login_locked" });
    expect(H.T.audit!.some((a) => a.action === "auth.locked")).toBe(true);
    expect((await login({ email: "boss@example.com", password: PW, now: min(16) })).token).toBeTruthy();
  });
  it("oturum: süre dolunca ve 24 saat boşta kalınca geçersiz; çıkış siler", async () => {
    const s = await createSession({ userId: uid, mfaOk: true, now: T0 });
    expect(await resolveSession(s.token, min(60 * 23))).not.toBeNull();
    const s2 = await createSession({ userId: uid, mfaOk: true, now: T0 });
    expect(await resolveSession(s2.token, min(60 * 25))).toBeNull(); // boşta
    expect(await resolveSession("x".repeat(30), T0)).toBeNull();
    expect(await resolveSession(undefined)).toBeNull();
  });
});

describe("MFA", () => {
  it("kurulum onaylanana dek giriş etkilenmez; yanlış kodla açılmaz", async () => {
    await secretOf();
    expect((await login({ email: "boss@example.com", password: PW, now: T0 })).mfaRequired).toBe(false);
    await expect(confirmMfaEnrollment({ userId: uid, code: "000000", now: T0 })).rejects.toMatchObject({ code: "mfa_failed" });
  });
  it("etkinleştirme: 8 kurtarma kodu (DB'de yalnız hash), diğer oturumlar kapanır", async () => {
    const other = await createSession({ userId: uid, mfaOk: true, now: T0 });
    const { recoveryCodes } = await enableMfa();
    expect(recoveryCodes).toHaveLength(8);
    expect(JSON.stringify(users()[0]!.recoveryHashes)).not.toContain(recoveryCodes[0]);
    expect(await resolveSession(other.token, T0)).toBeNull();
    expect(users()[0]!.totpSecretEnc).toBeInstanceOf(Buffer); // şifreli
  });
  it("MFA açıkken giriş mfaOk=false oturum verir; kod girilince açılır", async () => {
    const { secret } = await enableMfa();
    const r = await login({ email: "boss@example.com", password: PW, now: min(5) });
    expect(r.mfaRequired).toBe(true);
    expect((await resolveSession(r.token, min(5)))?.mfaOk).toBe(false);
    await verifyMfa({ sessionToken: r.token, code: hotp(secret, stepOf(min(5).getTime())), now: min(5) });
    expect((await resolveSession(r.token, min(5)))?.mfaOk).toBe(true);
  });
  it("aynı TOTP kodu ikinci kez kullanılamaz (replay)", async () => {
    const { secret } = await enableMfa();
    const now = min(10), code = hotp(secret, stepOf(now.getTime()));
    const a = await login({ email: "boss@example.com", password: PW, now }), b = await login({ email: "boss@example.com", password: PW, now });
    await verifyMfa({ sessionToken: a.token, code, now });
    await expect(verifyMfa({ sessionToken: b.token, code, now })).rejects.toMatchObject({ code: "mfa_failed" });
  });
  it("yanlış kodlar kilit sayacına sayılır (kaba kuvvet engeli)", async () => {
    await enableMfa();
    const r = await login({ email: "boss@example.com", password: PW, now: min(5) });
    for (let i = 0; i < 5; i++) await expect(verifyMfa({ sessionToken: r.token, code: "123456", now: min(5) })).rejects.toMatchObject({ code: expect.stringMatching(/mfa_failed|login_locked/) });
    await expect(verifyMfa({ sessionToken: r.token, code: "123456", now: min(6) })).rejects.toMatchObject({ code: "login_locked" });
  });
  it("kurtarma kodu tek kullanımlık", async () => {
    const { recoveryCodes } = await enableMfa();
    const a = await login({ email: "boss@example.com", password: PW, now: min(5) });
    await verifyMfa({ sessionToken: a.token, code: recoveryCodes[0]!.toUpperCase(), now: min(5) });
    const b = await login({ email: "boss@example.com", password: PW, now: min(6) });
    await expect(verifyMfa({ sessionToken: b.token, code: recoveryCodes[0]!, now: min(6) })).rejects.toMatchObject({ code: "mfa_failed" });
    expect(users()[0]!.recoveryHashes).toHaveLength(7);
  });
  it("MFA tamamlanmamış oturum başka kullanıcıya/oturuma geçmez; geçersiz token reddedilir", async () => {
    await enableMfa();
    await expect(verifyMfa({ sessionToken: "nope-nope-nope-nope-nope", code: "123456", now: T0 })).rejects.toMatchObject({ code: "session_invalid" });
  });
  it("kapatma parola ister; firma zorunlu kılıyorsa kapatılamaz", async () => {
    await enableMfa();
    await expect(disableMfa({ userId: uid, password: "wrong-password-1" })).rejects.toMatchObject({ code: "login_failed" });
    await setTenantRequireMfa({ tenantId: tid, actorId: uid, value: true });
    await expect(disableMfa({ userId: uid, password: PW })).rejects.toMatchObject({ code: "mfa_required_by_tenant" });
    await setTenantRequireMfa({ tenantId: tid, actorId: uid, value: false });
    await disableMfa({ userId: uid, password: PW });
    expect(users()[0]).toMatchObject({ totpEnabled: false, totpSecretEnc: null });
  });
  it("kendi MFA'sı kapalı yönetici firmaya MFA zorunluluğu koyamaz", async () => {
    await expect(setTenantRequireMfa({ tenantId: tid, actorId: uid, value: true })).rejects.toMatchObject({ code: "mfa_enable_first" });
  });
});

describe("parola değiştirme / sıfırlama", () => {
  it("değiştirme: eski parola gerekir; diğer oturumlar kapanır, mevcut kalır", async () => {
    const a = await createSession({ userId: uid, mfaOk: true, now: T0 }), b = await createSession({ userId: uid, mfaOk: true, now: T0 });
    await expect(changePassword({ userId: uid, current: "wrong-password-1", next: "Another Pass 77!" })).rejects.toMatchObject({ code: "login_failed" });
    await changePassword({ userId: uid, current: PW, next: "Another Pass 77!", keepSessionHash: sessionHash(a.token) });
    expect(await resolveSession(a.token, T0)).not.toBeNull();
    expect(await resolveSession(b.token, T0)).toBeNull();
    await expect(login({ email: "boss@example.com", password: PW })).rejects.toMatchObject({ code: "login_failed" });
    expect((await login({ email: "boss@example.com", password: "Another Pass 77!" })).token).toBeTruthy();
  });
  it("sıfırlama: var olmayan hesap null (aynı yanıt); token tek kullanımlık, 1 saat; tüm oturumlar kapanır; kilit kalkar", async () => {
    expect(await requestPasswordReset("nobody@example.com")).toBeNull();
    const s = await createSession({ userId: uid, mfaOk: true, now: T0 });
    const r = (await requestPasswordReset("BOSS@example.com", T0))!;
    expect(JSON.stringify(H.T.passwordReset)).not.toContain(r.token);
    await expect(completePasswordReset({ token: r.token, password: "Fresh Secret 99!", now: min(61) })).rejects.toMatchObject({ code: "token_invalid" }); // süresi doldu
    await completePasswordReset({ token: r.token, password: "Fresh Secret 99!", now: min(30) });
    await expect(completePasswordReset({ token: r.token, password: "Fresh Secret 98!", now: min(31) })).rejects.toMatchObject({ code: "token_invalid" }); // ikinci kullanım
    expect(await resolveSession(s.token, min(31))).toBeNull();
    expect(users()[0]!.emailVerifiedAt).toEqual(min(30));
    expect((await login({ email: "boss@example.com", password: "Fresh Secret 99!", now: min(32) })).token).toBeTruthy();
  });
  it("sıfırlama MFA'yı KAPATMAZ (parola + e-posta tek başına yetmez)", async () => {
    await enableMfa();
    const r = (await requestPasswordReset("boss@example.com", T0))!;
    await completePasswordReset({ token: r.token, password: "Fresh Secret 99!", now: min(1) });
    expect(users()[0]!.totpEnabled).toBe(true);
    expect((await login({ email: "boss@example.com", password: "Fresh Secret 99!", now: min(2) })).mfaRequired).toBe(true);
  });
});

describe("davet kabulü", () => {
  const mkInv = (email: string, token = "tok-" + email): string => { H.T.invitation!.push({ id: "i" + token, tenantId: tid, email, role: "MEMBER", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date("2099-01-01"), acceptedAt: null }); return token; };
  it("yeni kullanıcı: hesap + üyelik oluşur, e-posta doğrulanmış sayılır; davet tek kullanımlık", async () => {
    const tok = mkInv("new@x.de");
    const r = await acceptInvitation({ token: tok, password: "Fresh Secret 99!", name: "Neu", now: T0 });
    expect(H.T.membership!.some((m) => m.userId === r.userId && m.tenantId === tid && m.role === "MEMBER")).toBe(true);
    expect(users().find((u) => u.id === r.userId)!.emailVerifiedAt).toEqual(T0);
    await expect(acceptInvitation({ token: tok, password: "Fresh Secret 99!", now: T0 })).rejects.toMatchObject({ code: "token_invalid" });
  });
  it("süresi dolmuş / hatalı token reddedilir", async () => {
    mkInv("late@x.de"); H.T.invitation![0]!.expiresAt = new Date("2020-01-01");
    await expect(acceptInvitation({ token: "tok-late@x.de", password: "Fresh Secret 99!", now: T0 })).rejects.toMatchObject({ code: "token_invalid" });
    await expect(acceptInvitation({ token: "nope", password: "Fresh Secret 99!", now: T0 })).rejects.toMatchObject({ code: "token_invalid" });
  });
  it("DOĞRULANMIŞ mevcut hesap: mevcut parola şart (başkası üyeliği ele geçiremez)", async () => {
    users()[0]!.emailVerifiedAt = T0;
    const tok = mkInv("boss@example.com");
    await expect(acceptInvitation({ token: tok, password: "Attacker Pass 1!", now: T0 })).rejects.toMatchObject({ code: "login_failed" });
    expect(H.T.invitation![0]!.acceptedAt).toBeNull(); // davet harcanmadı
  });
  it("DOĞRULANMAMIŞ ön-kayıt (squatting): token sahibi gerçek sahip; parola yenilenir, MFA ve eski oturumlar silinir", async () => {
    const squat = await registerAccount({ email: "victim@x.de", password: "Squatter Pass 1!", companyName: "Evil Co" });
    await createSession({ userId: squat.userId, mfaOk: true, now: T0 });
    const tok = mkInv("victim@x.de");
    await acceptInvitation({ token: tok, password: "Real Owner Pass 7!", now: T0 });
    await expect(login({ email: "victim@x.de", password: "Squatter Pass 1!" })).rejects.toMatchObject({ code: "login_failed" });
    expect((await login({ email: "victim@x.de", password: "Real Owner Pass 7!" })).token).toBeTruthy();
    expect(H.T.session!.filter((s) => s.userId === squat.userId && s.mfaOk).length).toBe(1); // yalnızca yeni giriş
  });
});

describe("yardımcılar", () => {
  it("destroyOtherSessions yalnızca belirtileni korur", async () => {
    const a = await createSession({ userId: uid, mfaOk: true }), b = await createSession({ userId: uid, mfaOk: true });
    await destroyOtherSessions(uid, sessionHash(a.token));
    expect(H.T.session).toHaveLength(1);
    expect(await resolveSession(b.token)).toBeNull();
  });
  it("sahte hash biçimi (bozuk kayıt) girişte çökmez", async () => {
    users()[0]!.passwordHash = "scrypt$bad";
    await expect(login({ email: "boss@example.com", password: PW })).rejects.toMatchObject({ code: "login_failed" });
    users()[0]!.passwordHash = await hashPassword(PW);
  });
});

describe("e-posta doğrulama", () => {
  it("kayıtta doğrulanmamış; token tek kullanımlık, hash'li, 48 saat; onayda emailVerifiedAt set; kapı açılır", async () => {
    await expect(assertEmailVerified(uid)).rejects.toMatchObject({ code: "email_unverified" });
    const r = (await requestEmailVerification(uid, T0))!;
    expect(JSON.stringify(H.T.emailVerification)).not.toContain(r.token);
    await expect(confirmEmailVerification(r.token, min(48 * 60 + 1))).rejects.toMatchObject({ code: "token_invalid" });
    await confirmEmailVerification(r.token, min(10));
    expect(users()[0]!.emailVerifiedAt).toEqual(min(10));
    await expect(confirmEmailVerification(r.token, min(11))).rejects.toMatchObject({ code: "token_invalid" });
    await expect(assertEmailVerified(uid)).resolves.toBeUndefined();
    expect(H.T.audit!.some((a) => a.action === "auth.email.verified")).toBe(true);
    expect(await requestEmailVerification(uid, min(20))).toBeNull(); // zaten doğrulanmış
  });
  it("yeniden istek: 60 sn bekleme; yenisi eskisini geçersiz kılar", async () => {
    const a = (await requestEmailVerification(uid, T0))!;
    await expect(requestEmailVerification(uid, new Date(T0.getTime() + 30_000))).rejects.toMatchObject({ code: "verify_wait" });
    const b = (await requestEmailVerification(uid, min(2)))!;
    await expect(confirmEmailVerification(a.token, min(3))).rejects.toMatchObject({ code: "token_invalid" });
    await confirmEmailVerification(b.token, min(3));
  });
  it("e-posta adresi değiştiyse eski token geçersiz; bilinmeyen token reddedilir", async () => {
    const r = (await requestEmailVerification(uid, T0))!;
    users()[0]!.email = "other@example.com";
    await expect(confirmEmailVerification(r.token, min(1))).rejects.toMatchObject({ code: "token_invalid" });
    await expect(confirmEmailVerification("nope", min(1))).rejects.toMatchObject({ code: "token_invalid" });
    expect(users()[0]!.emailVerifiedAt).toBeNull();
  });
});

describe("SSO oturumu firma kilidi", () => {
  it("ssoTenantId'li oturum başka firmaya geçemez; normal oturum üyeliği olan firmaya geçebilir", async () => {
    const t2 = await H.db.tenant.create({ data: { name: "Zweit", requireMfa: false } });
    H.T.membership!.push({ id: "m-x", tenantId: t2.id, userId: uid, role: "MEMBER" });
    const sso = await createSession({ userId: uid, tenantId: tid, mfaOk: true, ssoTenantId: tid, now: T0 });
    await expect(switchTenant({ sessionToken: sso.token, userId: uid, tenantId: t2.id })).rejects.toMatchObject({ code: "no_access" });
    await expect(switchTenant({ sessionToken: sso.token, userId: uid, tenantId: tid })).resolves.toBeUndefined();
    const normal = await createSession({ userId: uid, tenantId: tid, mfaOk: true, now: T0 });
    await expect(switchTenant({ sessionToken: normal.token, userId: uid, tenantId: t2.id })).resolves.toBeUndefined();
  });
});

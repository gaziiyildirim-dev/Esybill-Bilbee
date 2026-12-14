import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { user: [], passkey: [], webauthnChallenge: [], membership: [], session: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) { if ("gt" in v) return r[k] > v.gt; if ("lt" in v) return r[k] < v.lt; return true; }
    return r[k] === v;
  });
  const table = (n: string) => ({
    findFirst: async ({ where = {} }: R = {}) => T[n]!.find((x) => ok(x, where)) ?? null,
    findMany: async ({ where = {}, take }: R = {}) => T[n]!.filter((x) => ok(x, where)).slice(0, take ?? 1e9),
    create: async ({ data }: R) => { const r = { id: `${n}${++seq}`, createdAt: new Date(), ...data }; T[n]!.push(r); return r; },
    updateMany: async ({ where, data }: R) => { const h = T[n]!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R = {}) => { const keep = T[n]!.filter((x) => !ok(x, where)); const c = T[n]!.length - keep.length; T[n] = keep; return { count: c }; },
  });
  const db: R = {}; for (const n of ["user", "passkey", "webauthnChallenge", "membership", "session"]) db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  const lib = { regVerified: true, authVerified: true, calls: [] as any[] };
  return { T, db, lib };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("./auth-service", () => ({ createSession: async (a: any) => { H.T.session!.push(a); return { token: "tok", maxAgeSec: 1 }; } }));
vi.mock("@simplewebauthn/server", () => ({
  generateRegistrationOptions: async (o: any) => { H.lib.calls.push(["regOpts", o]); return { challenge: "CH-REG", ...o }; },
  generateAuthenticationOptions: async (o: any) => { H.lib.calls.push(["authOpts", o]); return { challenge: "CH-AUTH", ...o }; },
  verifyRegistrationResponse: async (o: any) => { H.lib.calls.push(["regVerify", o]); if (!H.lib.regVerified) throw new Error("bad"); return { verified: true, registrationInfo: { credential: { id: "cred-1", publicKey: new Uint8Array([1, 2]), counter: 0, transports: ["internal"] }, credentialDeviceType: "multiDevice", credentialBackedUp: true } }; },
  verifyAuthenticationResponse: async (o: any) => { H.lib.calls.push(["authVerify", o]); if (!H.lib.authVerified) throw new Error("bad"); return { verified: true, authenticationInfo: { newCounter: o.credential.counter + 1, credentialBackedUp: true } }; },
}));

import { beginPasskeyLogin, beginPasskeyRegistration, deletePasskey, finishPasskeyLogin, finishPasskeyRegistration } from "./passkey-service";

const rp = { rpID: "erp.example.com", origin: "https://erp.example.com" };
const T0 = new Date("2026-05-01T10:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);
beforeEach(() => {
  for (const k of Object.keys(H.T)) H.T[k]!.length = 0;
  H.lib.regVerified = H.lib.authVerified = true; H.lib.calls.length = 0;
  H.T.user!.push({ id: "u1", email: "a@x.de", lockedUntil: null });
  H.T.membership!.push({ id: "m1", tenantId: "t1", userId: "u1" });
});
const register = async (now = T0) => { const b = await beginPasskeyRegistration("u1", rp, now); await finishPasskeyRegistration({ userId: "u1", ticket: b.ticket, response: { id: "cred-1" } as never, name: " MacBook ", rp, now }); };

describe("passkey kaydı", () => {
  it("seçenekler: UV + resident zorunlu, attestation none; challenge DB'de yalnızca hash'li; kayıt sonrası kimlik saklanır, denetim yazılır", async () => {
    const b = await beginPasskeyRegistration("u1", rp, T0);
    const opts = H.lib.calls[0]![1];
    expect(opts).toMatchObject({ rpID: "erp.example.com", attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" } });
    expect(JSON.stringify(H.T.webauthnChallenge)).not.toContain(b.ticket);
    await finishPasskeyRegistration({ userId: "u1", ticket: b.ticket, response: { id: "cred-1" } as never, name: " MacBook ", rp, now: min(1) });
    expect(H.T.passkey![0]).toMatchObject({ userId: "u1", credentialId: "cred-1", name: "MacBook", counter: 0, backedUp: true, transports: ["internal"] });
    expect(H.lib.calls.find((c) => c[0] === "regVerify")![1]).toMatchObject({ expectedChallenge: "CH-REG", expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true });
    expect(H.T.audit!.some((a) => a.action === "auth.passkey.add")).toBe(true);
  });
  it("ticket tek kullanımlık, 5 dk, başka kullanıcıya ait olamaz; doğrulama hatası reddedilir; aynı kimlik iki kez eklenemez; 10 sınırı", async () => {
    const b = await beginPasskeyRegistration("u1", rp, T0);
    await expect(finishPasskeyRegistration({ userId: "u1", ticket: b.ticket, response: {} as never, rp, now: min(6) })).rejects.toMatchObject({ code: "passkey_failed" }); // süresi doldu
    const c = await beginPasskeyRegistration("u1", rp, T0);
    await expect(finishPasskeyRegistration({ userId: "u2", ticket: c.ticket, response: {} as never, rp, now: min(1) })).rejects.toMatchObject({ code: "passkey_failed" }); // başka kullanıcı
    await expect(finishPasskeyRegistration({ userId: "u1", ticket: c.ticket, response: {} as never, rp, now: min(1) })).rejects.toMatchObject({ code: "passkey_failed" }); // zaten tüketildi
    H.lib.regVerified = false;
    const d = await beginPasskeyRegistration("u1", rp, T0);
    await expect(finishPasskeyRegistration({ userId: "u1", ticket: d.ticket, response: {} as never, rp, now: min(1) })).rejects.toMatchObject({ code: "passkey_failed" });
    H.lib.regVerified = true;
    await register(min(2));
    const e = await beginPasskeyRegistration("u1", rp, min(2));
    await expect(finishPasskeyRegistration({ userId: "u1", ticket: e.ticket, response: {} as never, rp, now: min(3) })).rejects.toMatchObject({ code: "passkey_failed" }); // aynı credential
    for (let i = 0; i < 9; i++) H.T.passkey!.push({ id: `p${i}`, userId: "u1", credentialId: `c${i}`, transports: [] });
    await expect(beginPasskeyRegistration("u1", rp, min(4))).rejects.toMatchObject({ code: "passkey_limit" });
  });
});

describe("passkey girişi", () => {
  it("başarılı: sayaç artar, oturum mfaOk=true; challenge ile tek kullanımlık; UV zorunlu ve rp bağlı", async () => {
    await register();
    const l = await beginPasskeyLogin(rp, min(5));
    const r = await finishPasskeyLogin({ ticket: l.ticket, response: { id: "cred-1" } as never, rp, ip: "1.2.3.4", now: min(6) });
    expect(r).toMatchObject({ token: "tok", userId: "u1" });
    expect(H.T.session![0]).toMatchObject({ userId: "u1", mfaOk: true });
    expect(H.T.passkey![0]).toMatchObject({ counter: 1, lastUsedAt: min(6) });
    expect(H.lib.calls.find((c) => c[0] === "authVerify")![1]).toMatchObject({ expectedChallenge: "CH-AUTH", expectedRPID: rp.rpID, requireUserVerification: true });
    await expect(finishPasskeyLogin({ ticket: l.ticket, response: { id: "cred-1" } as never, rp, now: min(7) })).rejects.toMatchObject({ code: "passkey_failed" }); // tekrar oynatma
  });
  it("bilinmeyen kimlik, doğrulama hatası, kilitli hesap reddedilir (oturum açılmaz)", async () => {
    await register();
    const a = await beginPasskeyLogin(rp, min(5));
    await expect(finishPasskeyLogin({ ticket: a.ticket, response: { id: "nope" } as never, rp, now: min(6) })).rejects.toMatchObject({ code: "passkey_failed" });
    H.lib.authVerified = false;
    const b = await beginPasskeyLogin(rp, min(5));
    await expect(finishPasskeyLogin({ ticket: b.ticket, response: { id: "cred-1" } as never, rp, now: min(6) })).rejects.toMatchObject({ code: "passkey_failed" });
    H.lib.authVerified = true; H.T.user![0]!.lockedUntil = min(30);
    const c = await beginPasskeyLogin(rp, min(5));
    await expect(finishPasskeyLogin({ ticket: c.ticket, response: { id: "cred-1" } as never, rp, now: min(6) })).rejects.toMatchObject({ code: "login_locked" });
    expect(H.T.session).toHaveLength(0);
  });
  it("login ticket'ı kayıt amacıyla kullanılamaz; silme yalnızca kendi passkey'ine", async () => {
    await register();
    const l = await beginPasskeyLogin(rp, min(5));
    await expect(finishPasskeyRegistration({ userId: "u1", ticket: l.ticket, response: {} as never, rp, now: min(6) })).rejects.toMatchObject({ code: "passkey_failed" });
    await expect(deletePasskey({ userId: "u2", id: H.T.passkey![0]!.id })).rejects.toMatchObject({ code: "not_found" });
    await deletePasskey({ userId: "u1", id: H.T.passkey![0]!.id });
    expect(H.T.passkey).toHaveLength(0);
  });
});

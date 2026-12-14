import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const H = vi.hoisted(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  type R = Record<string, any>;
  const T: Record<string, R[]> = { ssoConfig: [], ssoIdentity: [], ssoState: [], user: [], membership: [], session: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R): boolean => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) { if ("gt" in v) return r[k] > v.gt; if ("lt" in v) return r[k] < v.lt; return true; }
    return r[k] === v;
  });
  const table = (n: string) => ({
    findFirst: async ({ where = {} }: R = {}) => T[n]!.find((x) => ok(x, where)) ?? null,
    findMany: async ({ where = {} }: R = {}) => T[n]!.filter((x) => ok(x, where)),
    create: async ({ data }: R) => { const r = { id: `${n}${++seq}`, createdAt: new Date(), lockedUntil: null, ...data }; T[n]!.push(r); return r; },
    updateMany: async ({ where, data }: R) => { const h = T[n]!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R = {}) => { const keep = T[n]!.filter((x) => !ok(x, where)); const c = T[n]!.length - keep.length; T[n] = keep; return { count: c }; },
  });
  const db: R = {}; for (const n of Object.keys(T)) if (n !== "audit") db[n] = table(n);
  db.$transaction = async (f: (tx: R) => unknown) => f(db);
  return { T, db };
});
vi.mock("../core/tenant-db", () => ({ prismaBase: H.db }));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));
vi.mock("./auth-service", () => ({ createSession: async (a: any) => { H.T.session!.push(a); return { token: "tok", maxAgeSec: 1 }; } }));

import { configureSso, finishSso, startSso, type Http } from "./sso-service";

const ISS = "https://idp.example.com", CID = "client-1", RU = "https://erp.example.com/api/auth/sso/callback";
const T0 = new Date("2026-05-01T10:00:00Z");
const owner = { role: "OWNER" as const };
let key: { privateKey: any; publicKey: any }, jwk: any;
let claims: Record<string, unknown>, tokenStatus: number, signWith: any, disco: Record<string, unknown>;
const lastReq: { token?: URLSearchParams } = {};

const http: Http = async (url, init) => {
  if (url.endsWith("/.well-known/openid-configuration")) return { status: 200, json: async () => disco };
  if (url === `${ISS}/jwks`) return { status: 200, json: async () => ({ keys: [jwk] }) };
  if (url === `${ISS}/token`) {
    lastReq.token = new URLSearchParams(init?.body);
    const jwt = await new SignJWT({ ...claims }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuedAt(Math.floor(T0.getTime() / 1000)).setExpirationTime(Math.floor(T0.getTime() / 1000) + 600).sign(signWith ?? key.privateKey);
    return { status: tokenStatus, json: async () => ({ id_token: jwt }) };
  }
  throw new Error("unexpected " + url);
};

beforeEach(async () => {
  for (const k of Object.keys(H.T)) H.T[k]!.length = 0;
  key ??= await generateKeyPair("RS256", { extractable: true });
  jwk ??= { ...(await exportJWK(key.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  tokenStatus = 200; signWith = undefined;
  disco = { issuer: ISS, authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` };
  await configureSso({ tenantId: "t1", actorId: "u0", actor: owner, issuer: ISS + "/", clientId: CID, clientSecret: "s3cret", domains: ["@Example.com"], jit: false, enabled: true, http });
});
const login = async (over: Record<string, unknown> = {}, nonceOverride?: string) => {
  const { url } = await startSso({ email: "ann@example.com", redirectUri: RU, http, now: T0 });
  const q = new URL(url).searchParams;
  claims = { iss: ISS, aud: CID, sub: "sub-1", email: "ann@example.com", email_verified: true, nonce: nonceOverride ?? q.get("nonce"), name: "Ann", ...over };
  return { q, run: (state = q.get("state")!, now = T0) => finishSso({ code: "CODE", state, redirectUri: RU, ip: "1.1.1.1", http, now }) };
};

describe("SSO yapılandırması", () => {
  it("doğrulama: yetki, https issuer, alan adı biçimi/çakışması, discovery uyuşmazlığı; sır şifreli saklanır", async () => {
    const base = { tenantId: "t2", actorId: "u", actor: owner, issuer: ISS, clientId: CID, clientSecret: "x", domains: ["other.com"], jit: false, enabled: true, http };
    await expect(configureSso({ ...base, actor: { role: "MEMBER" } })).rejects.toThrow("Yetki yok");
    await expect(configureSso({ ...base, issuer: "http://idp.example.com" })).rejects.toMatchObject({ code: "sso_issuer" });
    await expect(configureSso({ ...base, domains: ["not a domain"] })).rejects.toMatchObject({ code: "sso_domains" });
    await expect(configureSso({ ...base, domains: ["example.com"] })).rejects.toMatchObject({ code: "sso_domain_taken" });
    disco = { ...disco, issuer: "https://evil.example.com" };
    await expect(configureSso({ ...base })).rejects.toMatchObject({ code: "sso_issuer" });
    disco = { ...disco, issuer: ISS, token_endpoint: "http://idp.example.com/token" };
    await expect(configureSso({ ...base })).rejects.toMatchObject({ code: "sso_issuer" });
    expect(JSON.stringify(H.T.ssoConfig)).not.toContain("s3cret");
    expect(H.T.ssoConfig![0]).toMatchObject({ issuer: ISS, domains: ["example.com"] });
  });
});

describe("SSO girişi", () => {
  it("yetkilendirme URL'si: PKCE S256, state/nonce; state DB'de hash'li; bilinmeyen domain reddedilir", async () => {
    const { q } = await login();
    expect(q.get("code_challenge_method")).toBe("S256"); expect(q.get("code_challenge")!.length).toBeGreaterThan(30);
    expect(q.get("client_id")).toBe(CID); expect(q.get("redirect_uri")).toBe(RU); expect(q.get("scope")).toBe("openid email profile");
    expect(JSON.stringify(H.T.ssoState)).not.toContain(q.get("state")!);
    await expect(startSso({ email: "x@other.org", redirectUri: RU, http, now: T0 })).rejects.toMatchObject({ code: "sso_not_configured" });
  });
  it("JIT kapalı + hesap yok → sso_no_account; JIT açık → MEMBER oluşur, kimlik bağlanır, oturum SSO firmasına kısıtlı", async () => {
    await expect((await login()).run()).rejects.toMatchObject({ code: "sso_no_account" });
    H.T.ssoConfig![0]!.jit = true;
    const r = await (await login()).run();
    expect(r.token).toBe("tok");
    expect(H.T.membership![0]).toMatchObject({ tenantId: "t1", role: "MEMBER" });
    expect(H.T.session![0]).toMatchObject({ ssoTenantId: "t1", tenantId: "t1", mfaOk: true });
    expect(H.T.ssoIdentity).toHaveLength(1);
    expect(lastReq.token!.get("code_verifier")).toBeTruthy(); expect(lastReq.token!.get("client_secret")).toBe("s3cret");
    // ikinci giriş: kimlik üzerinden (e-posta değişse bile aynı kullanıcı)
    await (await login({ email: "ann.new@example.com" })).run();
    expect(H.T.user).toHaveLength(1);
  });
  it("mevcut ÜYE e-postayla eşleşir; üyeliği olmayan mevcut hesap ele geçirilemez (sso_user_conflict)", async () => {
    H.T.user!.push({ id: "u1", email: "ann@example.com" });
    await expect((await login()).run()).rejects.toMatchObject({ code: "sso_user_conflict" });
    expect(H.T.ssoIdentity).toHaveLength(0);
    H.T.membership!.push({ id: "m1", tenantId: "t1", userId: "u1", role: "ADMIN" });
    await (await login()).run();
    expect(H.T.ssoIdentity![0]).toMatchObject({ userId: "u1" });
    H.T.membership!.length = 0; // üyelik sonradan kaldırıldı
    await expect((await login()).run()).rejects.toMatchObject({ code: "no_access" });
  });
  it("reddedilenler: yanlış nonce, yanlış audience, e-posta doğrulanmamış, domain dışı e-posta, süresi dolmuş token, yanlış imza, token uç hatası", async () => {
    H.T.ssoConfig![0]!.jit = true;
    await expect((await login({}, "wrong")).run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login({ aud: "other" })).run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login({ email_verified: false })).run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login({ email_verified: "true" })).run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login({ email: "ann@evil.com" })).run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login()).run(undefined, new Date(T0.getTime() + 3600_000))).rejects.toMatchObject({ code: "sso_failed" }); // exp geçti (state da)
    signWith = (await generateKeyPair("RS256")).privateKey;
    await expect((await login()).run()).rejects.toMatchObject({ code: "sso_failed" });
    signWith = undefined; tokenStatus = 400;
    await expect((await login()).run()).rejects.toMatchObject({ code: "sso_failed" });
    expect(H.T.session).toHaveLength(0); expect(H.T.user).toHaveLength(0);
  });
  it("state tek kullanımlık ve bilinmeyen state reddedilir; kilitli kullanıcı girmez", async () => {
    H.T.ssoConfig![0]!.jit = true;
    const l = await login();
    await l.run();
    await expect(l.run()).rejects.toMatchObject({ code: "sso_failed" });
    await expect((await login()).run("unknown-state")).rejects.toMatchObject({ code: "sso_failed" });
    H.T.user![0]!.lockedUntil = new Date(T0.getTime() + 600_000);
    await expect((await login()).run()).rejects.toMatchObject({ code: "sso_failed" });
  });
});

import { createHash, randomBytes } from "node:crypto";
import { createLocalJWKSet, jwtVerify } from "jose";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";
import { encryptJson, decryptJson } from "../core/crypto";
import { assertResolvesPublic, checkWebhookUrl } from "../webhooks/net";
import { createSession } from "./auth-service";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const b64u = (b: Buffer) => b.toString("base64url");
const STATE_MS = 10 * 60_000;
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

/** SSRF-geschützter Abruf für IdP-Endpunkte: https, öffentliche Adressen, keine Redirects, 10 s, ≤ 1 MB. (DNS-Prüfung und Verbindung sind getrennt → Rebinding-Restrisiko, siehe docs.) */
export type Http = (url: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json: () => Promise<unknown> }>;
export const guardedHttp: Http = async (url, init = {}) => {
  const u = checkWebhookUrl(url);
  await assertResolvesPublic(u.hostname.replace(/^\[|\]$/g, ""));
  const r = await fetch(u, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
  const text = await r.text();
  if (text.length > 1_000_000) throw new AppError("sso_failed");
  return { status: r.status, json: async () => JSON.parse(text) };
};

const normDomain = (d: string) => d.trim().toLowerCase().replace(/^@/, "");
export async function configureSso(a: { tenantId: string; actorId: string; actor: ActorLike; issuer: string; clientId: string; clientSecret?: string; domains: string[]; jit: boolean; enabled: boolean; http?: Http }) {
  assertCan(a.actor, "team:manage");
  const issuer = a.issuer.trim().replace(/\/+$/, "");
  try { checkWebhookUrl(issuer); } catch { throw new AppError("sso_issuer"); }
  const domains = [...new Set(a.domains.map(normDomain).filter(Boolean))];
  if (!domains.length || domains.length > 10 || domains.some((d) => !DOMAIN_RE.test(d))) throw new AppError("sso_domains");
  if (!a.clientId.trim()) throw new AppError("sso_failed");
  const existing = await prismaBase.ssoConfig.findFirst({ where: { tenantId: a.tenantId } });
  if (!existing && !a.clientSecret?.trim()) throw new AppError("sso_failed");
  const taken = (await prismaBase.ssoConfig.findMany({ where: {}, select: { tenantId: true, domains: true } })).find((c) => c.tenantId !== a.tenantId && c.domains.some((d) => domains.includes(d)));
  if (taken) throw new AppError("sso_domain_taken");
  await discover(issuer, a.http ?? guardedHttp); // Erreichbarkeit + issuer-Übereinstimmung sofort prüfen
  const data = { issuer, clientId: a.clientId.trim(), domains, jit: a.jit, enabled: a.enabled, ...(a.clientSecret?.trim() ? { clientSecretEnc: encryptJson(a.clientSecret.trim()) as never } : {}) };
  await prismaBase.$transaction(async (tx) => {
    if (existing) await tx.ssoConfig.updateMany({ where: { tenantId: a.tenantId }, data });
    else await tx.ssoConfig.create({ data: { tenantId: a.tenantId, ...data } as never });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "sso.configure", entity: "SsoConfig", entityId: a.tenantId, payload: { issuer, domains, jit: a.jit, enabled: a.enabled } });
  });
}

interface Disco { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
async function discover(issuer: string, http: Http): Promise<Disco> {
  const r = await http(`${issuer}/.well-known/openid-configuration`);
  const d = (await r.json()) as Partial<Disco>;
  if (r.status !== 200 || d.issuer !== issuer || !d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) throw new AppError("sso_issuer");
  for (const u of [d.authorization_endpoint, d.token_endpoint, d.jwks_uri]) { try { checkWebhookUrl(u); } catch { throw new AppError("sso_issuer"); } }
  return d as Disco;
}

/** Schritt 1: E-Mail-Domain → Firma → Autorisierungs-URL (Code-Flow + PKCE S256 + state + nonce). */
export async function startSso(a: { email: string; redirectUri: string; http?: Http; now?: Date }) {
  const now = a.now ?? new Date();
  const domain = a.email.trim().toLowerCase().split("@")[1] ?? "";
  const cfg = (await prismaBase.ssoConfig.findMany({ where: { enabled: true } })).find((c) => c.domains.includes(domain));
  if (!domain || !cfg) throw new AppError("sso_not_configured");
  const d = await discover(cfg.issuer, a.http ?? guardedHttp);
  const state = b64u(randomBytes(24)), nonce = b64u(randomBytes(24)), verifier = b64u(randomBytes(32));
  await prismaBase.ssoState.deleteMany({ where: { expiresAt: { lt: now } } as never });
  await prismaBase.ssoState.create({ data: { tokenHash: sha(state), tenantId: cfg.tenantId, nonce, codeVerifier: verifier, expiresAt: new Date(now.getTime() + STATE_MS) } });
  const q = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: a.redirectUri, scope: "openid email profile", state, nonce, code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", login_hint: a.email.trim() });
  return { url: `${d.authorization_endpoint}${d.authorization_endpoint.includes("?") ? "&" : "?"}${q}` };
}

/**
 * Schritt 2: Code → ID-Token prüfen → Benutzer zuordnen → Sitzung (nur für diese Firma).
 * Zuordnung: (Firma, Issuer, sub) → sonst E-Mail eines bestehenden MITGLIEDS dieser Firma → sonst JIT (nur wenn aktiv und E-Mail frei).
 * Ein bestehendes Konto OHNE Mitgliedschaft wird nie übernommen (sso_user_conflict).
 */
export async function finishSso(a: { code: string; state: string; redirectUri: string; ip?: string; userAgent?: string; http?: Http; now?: Date }) {
  const now = a.now ?? new Date(), http = a.http ?? guardedHttp;
  const st = await prismaBase.ssoState.findFirst({ where: { tokenHash: sha(a.state), expiresAt: { gt: now } } as never });
  if (!st) throw new AppError("sso_failed");
  if ((await prismaBase.ssoState.deleteMany({ where: { id: st.id } })).count !== 1) throw new AppError("sso_failed"); // tek kullanımlık
  const cfg = await prismaBase.ssoConfig.findFirst({ where: { tenantId: st.tenantId, enabled: true } });
  if (!cfg) throw new AppError("sso_failed");
  const d = await discover(cfg.issuer, http);
  const tok = await http(d.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", code: a.code, redirect_uri: a.redirectUri, client_id: cfg.clientId, client_secret: decryptJson<string>(Buffer.from(cfg.clientSecretEnc)), code_verifier: st.codeVerifier }).toString() });
  const tj = (await tok.json()) as { id_token?: string };
  if (tok.status !== 200 || !tj.id_token) throw new AppError("sso_failed");
  const jwks = (await (await http(d.jwks_uri)).json()) as Parameters<typeof createLocalJWKSet>[0];
  let claims: Record<string, unknown>;
  try {
    const v = await jwtVerify(tj.id_token, createLocalJWKSet(jwks), { issuer: cfg.issuer, audience: cfg.clientId, algorithms: ["RS256", "RS384", "RS512", "ES256", "ES384", "PS256"], clockTolerance: 60, currentDate: now });
    claims = v.payload as Record<string, unknown>;
  } catch { throw new AppError("sso_failed"); }
  const sub = typeof claims.sub === "string" ? claims.sub : "", email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (claims.nonce !== st.nonce || !sub || !email || claims.email_verified !== true) throw new AppError("sso_failed");
  if (!cfg.domains.includes(email.split("@")[1] ?? "")) throw new AppError("sso_failed");

  let userId: string | null = (await prismaBase.ssoIdentity.findFirst({ where: { tenantId: cfg.tenantId, issuer: cfg.issuer, subject: sub } }))?.userId ?? null;
  if (!userId) {
    const u = await prismaBase.user.findFirst({ where: { email } });
    if (u) {
      if (!(await prismaBase.membership.findFirst({ where: { userId: u.id, tenantId: cfg.tenantId } }))) throw new AppError("sso_user_conflict");
      userId = u.id;
    } else if (cfg.jit) {
      const nu = await prismaBase.user.create({ data: { email, name: typeof claims.name === "string" ? claims.name.slice(0, 100) : null, authId: `sso:${randomBytes(12).toString("hex")}`, emailVerifiedAt: now } });
      await prismaBase.membership.create({ data: { tenantId: cfg.tenantId, userId: nu.id, role: "MEMBER" } });
      userId = nu.id;
    } else throw new AppError("sso_no_account");
    await prismaBase.ssoIdentity.create({ data: { tenantId: cfg.tenantId, issuer: cfg.issuer, subject: sub, userId } });
  }
  const user = await prismaBase.user.findFirst({ where: { id: userId } });
  if (!user || (user.lockedUntil && user.lockedUntil > now)) throw new AppError("sso_failed");
  if (!(await prismaBase.membership.findFirst({ where: { userId, tenantId: cfg.tenantId } }))) throw new AppError("no_access"); // Mitgliedschaft wurde entzogen
  await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: cfg.tenantId, actorId: userId!, action: "auth.sso.login", entity: "User", entityId: userId!, payload: { issuer: cfg.issuer } }); });
  const s = await createSession({ userId, tenantId: cfg.tenantId, ssoTenantId: cfg.tenantId, mfaOk: true, ip: a.ip, userAgent: a.userAgent, now });
  return { ...s, userId };
}

export const getSsoConfig = (tenantId: string) => prismaBase.ssoConfig.findFirst({ where: { tenantId } });

import { createHash, randomBytes } from "node:crypto";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON, AuthenticatorTransportFuture } from "@simplewebauthn/server";
import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { createSession } from "./auth-service";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const CHALLENGE_MS = 5 * 60_000, MAX_PASSKEYS = 10;
export interface Rp { rpID: string; origin: string; rpName?: string }

async function auditUser(userId: string, action: string, payload: Record<string, unknown> = {}) {
  const ms = await prismaBase.membership.findMany({ where: { userId }, select: { tenantId: true }, take: 20 });
  for (const m of ms) await prismaBase.$transaction(async (tx) => { await appendAudit(tx, { tenantId: m.tenantId, actorId: userId, action, entity: "User", entityId: userId, payload: payload as never }); });
}
async function storeChallenge(challenge: string, purpose: "register" | "login", userId: string | null, now: Date) {
  const ticket = randomBytes(24).toString("base64url");
  await prismaBase.webauthnChallenge.deleteMany({ where: { expiresAt: { lt: now } } as never }); // eski kayıtları temizle
  await prismaBase.webauthnChallenge.create({ data: { tokenHash: sha(ticket), challenge, userId, purpose, expiresAt: new Date(now.getTime() + CHALLENGE_MS) } });
  return ticket;
}
/** Tek kullanımlık tüketim: deleteMany sayısı 1 değilse (yarış/tekrar) reddedilir. */
async function consumeChallenge(ticket: string, purpose: "register" | "login", now: Date) {
  const row = await prismaBase.webauthnChallenge.findFirst({ where: { tokenHash: sha(ticket), purpose, expiresAt: { gt: now } } as never });
  if (!row) throw new AppError("passkey_failed");
  const del = await prismaBase.webauthnChallenge.deleteMany({ where: { id: row.id } });
  if (del.count !== 1) throw new AppError("passkey_failed");
  return row;
}

export async function beginPasskeyRegistration(userId: string, rp: Rp, now = new Date()) {
  const u = await prismaBase.user.findFirst({ where: { id: userId } });
  if (!u) throw new AppError("not_found");
  const existing = await prismaBase.passkey.findMany({ where: { userId } });
  if (existing.length >= MAX_PASSKEYS) throw new AppError("passkey_limit");
  const options = await generateRegistrationOptions({
    rpName: rp.rpName ?? "saas-erp", rpID: rp.rpID, userName: u.email, userID: new TextEncoder().encode(u.id), attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credentialId, transports: p.transports as AuthenticatorTransportFuture[] })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return { options, ticket: await storeChallenge(options.challenge, "register", userId, now) };
}

export async function finishPasskeyRegistration(a: { userId: string; ticket: string; response: RegistrationResponseJSON; name?: string; rp: Rp; now?: Date }) {
  const now = a.now ?? new Date();
  const ch = await consumeChallenge(a.ticket, "register", now);
  if (ch.userId !== a.userId) throw new AppError("passkey_failed");
  let v;
  try { v = await verifyRegistrationResponse({ response: a.response, expectedChallenge: ch.challenge, expectedOrigin: a.rp.origin, expectedRPID: a.rp.rpID, requireUserVerification: true }); }
  catch { throw new AppError("passkey_failed"); }
  if (!v.verified || !v.registrationInfo) throw new AppError("passkey_failed");
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  if (await prismaBase.passkey.findFirst({ where: { credentialId: credential.id } })) throw new AppError("passkey_failed");
  const count = (await prismaBase.passkey.findMany({ where: { userId: a.userId } })).length;
  if (count >= MAX_PASSKEYS) throw new AppError("passkey_limit");
  await prismaBase.passkey.create({ data: { userId: a.userId, credentialId: credential.id, publicKey: new Uint8Array(credential.publicKey), counter: credential.counter, transports: (credential.transports ?? []) as string[], name: (a.name ?? "").trim().slice(0, 60) || "Passkey", deviceType: credentialDeviceType, backedUp: credentialBackedUp } });
  await auditUser(a.userId, "auth.passkey.add");
}

/** Kullanıcı adsız (discoverable) giriş: allowCredentials boş; kullanıcı kimlik bilgisinden bulunur. */
export async function beginPasskeyLogin(rp: Rp, now = new Date()) {
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required" });
  return { options, ticket: await storeChallenge(options.challenge, "login", null, now) };
}

/** Passkey (UV zorunlu) parola + ikinci faktörün yerini tutar → oturum mfaOk=true. Kilitli hesap girmez. */
export async function finishPasskeyLogin(a: { ticket: string; response: AuthenticationResponseJSON; rp: Rp; ip?: string; userAgent?: string; now?: Date }) {
  const now = a.now ?? new Date();
  const ch = await consumeChallenge(a.ticket, "login", now);
  const pk = await prismaBase.passkey.findFirst({ where: { credentialId: a.response.id } });
  if (!pk) throw new AppError("passkey_failed");
  const user = await prismaBase.user.findFirst({ where: { id: pk.userId } });
  if (!user) throw new AppError("passkey_failed");
  if (user.lockedUntil && user.lockedUntil > now) throw new AppError("login_locked", { minutes: Math.max(1, Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60000)) });
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response: a.response, expectedChallenge: ch.challenge, expectedOrigin: a.rp.origin, expectedRPID: a.rp.rpID, requireUserVerification: true,
      credential: { id: pk.credentialId, publicKey: new Uint8Array(pk.publicKey), counter: pk.counter, transports: pk.transports as AuthenticatorTransportFuture[] },
    });
  } catch { throw new AppError("passkey_failed"); }
  if (!v.verified) throw new AppError("passkey_failed");
  await prismaBase.passkey.updateMany({ where: { id: pk.id }, data: { counter: v.authenticationInfo.newCounter, lastUsedAt: now, backedUp: v.authenticationInfo.credentialBackedUp } });
  await auditUser(user.id, "auth.passkey.login");
  const s = await createSession({ userId: user.id, mfaOk: true, ip: a.ip, userAgent: a.userAgent, now });
  return { ...s, userId: user.id };
}

export const listPasskeys = (userId: string) => prismaBase.passkey.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
export const hasPasskey = async (userId: string) => (await prismaBase.passkey.findMany({ where: { userId }, take: 1 })).length > 0;
export async function deletePasskey(a: { userId: string; id: string }) {
  const r = await prismaBase.passkey.deleteMany({ where: { id: a.id, userId: a.userId } });
  if (r.count !== 1) throw new AppError("not_found");
  await auditUser(a.userId, "auth.passkey.remove");
}

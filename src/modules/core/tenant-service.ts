import { AppError } from "./errors";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prismaBase, tenantDb } from "./tenant-db";
import { assertCan, type ActorLike, type Role } from "./rbac";
import { checkLimit, type Plan } from "../billing/plans";
import { GENESIS_HASH, computeHash } from "./audit";

export const RegisterInput = z.object({
  authId: z.string().min(1), // kimlik sağlayıcıdan (Auth.js/Supabase vb.)
  email: z.string().email(),
  userName: z.string().min(1).optional(),
  companyName: z.string().min(2),
  country: z.string().length(2).default("DE"),
  vatId: z.string().optional(),
});
export type RegisterInput = z.infer<typeof RegisterInput>;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Şirket kaydı: kullanıcı + tenant + OWNER üyelik + varsayılan depo + fatura numara serileri, tek transaction. */
export async function registerTenant(raw: RegisterInput) {
  const input = RegisterInput.parse(raw);
  const year = new Date().getFullYear();

  return prismaBase.$transaction(async (tx) => {
    const user = await tx.user.upsert({
      where: { authId: input.authId },
      update: {},
      create: { authId: input.authId, email: input.email, name: input.userName },
    });
    const tenant = await tx.tenant.create({
      data: { name: input.companyName, country: input.country, vatId: input.vatId },
    });
    await tx.membership.create({ data: { tenantId: tenant.id, userId: user.id, role: "OWNER" } });
    await tx.warehouse.create({ data: { tenantId: tenant.id, name: "Hauptlager", isDefault: true } });
    await tx.numberSeries.createMany({
      data: [
        { tenantId: tenant.id, kind: "INVOICE", prefix: "RE-", year },
        { tenantId: tenant.id, kind: "CREDIT_NOTE", prefix: "GS-", year },
      ],
    });
    await tx.auditLog.create({
      data: {
        tenantId: tenant.id,
        actorId: user.id,
        action: "tenant.created",
        entity: "Tenant",
        entityId: tenant.id,
        payload: { name: tenant.name },
        prevHash: GENESIS_HASH,
        hash: computeHash(GENESIS_HASH, { name: tenant.name }),
      },
    });
    return { tenantId: tenant.id, userId: user.id };
  });
}

export const InviteInput = z.object({
  email: z.string().email(),
  role: z.enum(["ADMIN", "MEMBER", "ACCOUNTANT_READONLY"]), // OWNER davetle verilmez
});

/** Davet: ham token yalnızca e-postaya gider, DB'de hash'i durur. 7 gün geçerli. */
export async function inviteMember(args: {
  tenantId: string; actorId: string; actorRole: ActorLike; plan: Plan; input: z.infer<typeof InviteInput>;
}) {
  assertCan(args.actorRole, "team:manage");
  const input = InviteInput.parse(args.input);
  const db = tenantDb(args.tenantId);

  // Steuerberater koltuğu plan limitine sayılmaz.
  if (input.role !== "ACCOUNTANT_READONLY") {
    const seats = await db.membership.count({ where: { role: { not: "ACCOUNTANT_READONLY" } } });
    const c = checkLimit(args.plan, "seats", seats);
    if (!c.ok) throw new AppError("seat_limit", { limit: c.limit ?? "∞", upgrade: c.suggestUpgradeTo ?? "-" });
  }

  const token = randomBytes(32).toString("base64url");
  await db.invitation.create({
    data: {
      email: input.email.toLowerCase(),
      role: input.role,
      tokenHash: sha256(token),
      invitedById: args.actorId,
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    } as never,
  });
  return { token }; // TODO(sor): e-posta sağlayıcısı (Resend/Postmark AB bölgesi) ile gönder
}

export async function acceptInvitation(args: { token: string; authId: string; email: string }) {
  const tokenHash = sha256(args.token);
  return prismaBase.$transaction(async (tx) => {
    const inv = await tx.invitation.findUnique({ where: { tokenHash } });
    if (!inv || inv.acceptedAt || inv.expiresAt < new Date()) throw new AppError("invite_invalid");
    if (inv.email !== args.email.toLowerCase()) throw new AppError("invite_email");

    const user = await tx.user.upsert({
      where: { authId: args.authId },
      update: {},
      create: { authId: args.authId, email: args.email },
    });
    await tx.membership.upsert({
      where: { tenantId_userId: { tenantId: inv.tenantId, userId: user.id } },
      update: { role: inv.role },
      create: { tenantId: inv.tenantId, userId: user.id, role: inv.role },
    });
    await tx.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } });
    return { tenantId: inv.tenantId, userId: user.id };
  });
}

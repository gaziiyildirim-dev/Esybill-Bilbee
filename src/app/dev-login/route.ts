import { cookies } from "next/headers";
import { prismaBase } from "@/modules/core/tenant-db";

/** YALNIZCA GELİŞTİRME: seed kullanıcısıyla giriş. Üretimde 404 (ALLOW_DEV_AUTH=1 olmadıkça). */
export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEV_AUTH !== "1") return new Response("Not found", { status: 404 });
  const as = new URL(req.url).searchParams.get("as") ?? "dev-owner";
  const m = await prismaBase.membership.findFirst({ where: { user: { authId: as } }, orderBy: { id: "asc" } });
  if (!m) return new Response(`Kullanıcı yok: ${as}. Önce 'npm run db:seed' çalıştırın.`, { status: 404 });
  const c = await cookies();
  c.set("dev_auth", as, { httpOnly: true, sameSite: "lax", path: "/" });
  c.set("dev_tenant", m.tenantId, { httpOnly: true, sameSite: "lax", path: "/" });
  return Response.redirect(new URL("/", req.url), 302);
}

import { cookies, headers } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth";
import { ssoRedirectUri } from "@/lib/origin";
import { allowShared } from "@/modules/core/rate-limit";
import { AppError } from "@/modules/core/errors";
import { finishSso } from "@/modules/auth/sso-service";
import { errorText } from "@/i18n/translate";
import { getT } from "@/i18n/server";

export const runtime = "nodejs";
const back = (req: Request, path: string, err?: string) => { const u = new URL(path, req.url); if (err) u.searchParams.set("err", err); return Response.redirect(u, 302); };

export async function GET(req: Request) {
  const h = await headers();
  const { t } = await getT();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
  if (!(await allowShared(`sso:${ip}`, 30, 10 * 60_000))) return back(req, "/login", t("err.rate_limited"));
  const q = new URL(req.url).searchParams;
  const code = q.get("code"), state = q.get("state");
  if (!code || !state || q.get("error")) return back(req, "/login", t("err.sso_failed"));
  try {
    const s = await finishSso({ code, state, redirectUri: await ssoRedirectUri(), ip, userAgent: h.get("user-agent") ?? undefined });
    (await cookies()).set(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: s.maxAgeSec });
    return back(req, "/");
  } catch (e) {
    if (!(e instanceof AppError)) console.error("sso callback", String(e));
    return back(req, "/login", e instanceof AppError ? errorText(e, t) : t("err.sso_failed"));
  }
}

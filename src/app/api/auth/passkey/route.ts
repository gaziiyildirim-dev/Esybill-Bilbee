import { cookies, headers } from "next/headers";
import { SESSION_COOKIE, getContext } from "@/lib/auth";
import { allowShared } from "@/modules/core/rate-limit";
import { AppError } from "@/modules/core/errors";
import { beginPasskeyLogin, beginPasskeyRegistration, finishPasskeyLogin, finishPasskeyRegistration, type Rp } from "@/modules/auth/passkey-service";

export const runtime = "nodejs";
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: { "cache-control": "no-store" } });

/** RP-Kimliği: APP_URL (Produktion) sonst Host-Header. Origin ve rpID daran gebunden → Phishing-Domain kann Passkey nicht nutzen. */
async function rpOf(): Promise<Rp> {
  const h = await headers();
  const base = process.env.APP_URL ? new URL(process.env.APP_URL) : new URL(`${h.get("x-forwarded-proto") ?? (process.env.NODE_ENV === "production" ? "https" : "http")}://${h.get("host") ?? "localhost"}`);
  return { rpID: base.hostname, origin: base.origin };
}

/** POST { op: "register-options" | "register-verify" | "login-options" | "login-verify", ... } */
export async function POST(req: Request) {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
  if (!(await allowShared(`passkey:${ip}`, 30, 10 * 60_000))) return json({ error: "rate_limited" }, 429);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const rp = await rpOf();
  try {
    switch (body?.op) {
      case "register-options": { const ctx = await getContext({ allowMfaGap: true }); return json(await beginPasskeyRegistration(ctx.userId, rp)); }
      case "register-verify": { const ctx = await getContext({ allowMfaGap: true }); await finishPasskeyRegistration({ userId: ctx.userId, ticket: String(body.ticket ?? ""), response: body.response, name: typeof body.name === "string" ? body.name : undefined, rp }); return json({ ok: true }); }
      case "login-options": return json(await beginPasskeyLogin(rp));
      case "login-verify": {
        const s = await finishPasskeyLogin({ ticket: String(body.ticket ?? ""), response: body.response, rp, ip, userAgent: h.get("user-agent") ?? undefined });
        (await cookies()).set(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: s.maxAgeSec });
        return json({ ok: true });
      }
      default: return json({ error: "bad_request" }, 400);
    }
  } catch (e) {
    if (e instanceof AppError) return json({ error: e.code, params: e.params }, 400);
    if ((e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw e;
    console.error("passkey error", String(e));
    return json({ error: "passkey_failed" }, 400);
  }
}

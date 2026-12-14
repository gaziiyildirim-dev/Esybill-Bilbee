import { headers } from "next/headers";
/** Öffentlicher Ursprung der App: APP_URL (Produktion) sonst Host-Header. */
export async function appOrigin(): Promise<URL> {
  if (process.env.APP_URL) return new URL(process.env.APP_URL);
  const h = await headers();
  return new URL(`${h.get("x-forwarded-proto") ?? (process.env.NODE_ENV === "production" ? "https" : "http")}://${h.get("host") ?? "localhost"}`);
}
export const ssoRedirectUri = async () => `${(await appOrigin()).origin}/api/auth/sso/callback`;

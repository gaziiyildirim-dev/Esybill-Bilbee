import { openapi } from "@/modules/api/openapi";

export const runtime = "nodejs";
export const GET = () => Response.json(openapi, { headers: { "cache-control": "public, max-age=300" } });

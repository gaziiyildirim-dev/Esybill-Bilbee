import { getContext } from "@/lib/auth";
import { can } from "@/modules/core/rbac";
import { labelStorage, wormStorage } from "@/lib/deps";

export const runtime = "nodejs";

/** Dosya indirme. Anahtar yalnızca kendi tenant'ının önekiyle başlıyorsa ve yetki varsa servis edilir. */
export async function GET(req: Request) {
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const ctx = await getContext();
  if (!key.startsWith(`${ctx.tenantId}/`) || key.includes("..")) return new Response("Nicht gefunden", { status: 404 });

  const [, area] = key.split("/");
  const isLabel = area === "labels" || area === "customs";
  const allowed = isLabel ? can(ctx, "orders:read") : area === "inbound" ? can(ctx, "inbound:read") : can(ctx, "invoices:read");
  if (!allowed) return new Response("Keine Berechtigung", { status: 403 });

  try {
    const bytes = await (isLabel ? labelStorage : wormStorage).get(key);
    const type = key.endsWith(".xml") ? "application/xml" : key.endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
    return new Response(Buffer.from(bytes), {
      headers: { "content-type": type, "content-disposition": `inline; filename="${key.split("/").pop()}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
    });
  } catch {
    return new Response("Nicht gefunden", { status: 404 });
  }
}

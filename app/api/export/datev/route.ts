import { requirePerm } from "@/lib/auth";
import { exportDatevForPeriod } from "@/modules/accounting/datev-export";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await requirePerm("accounting:export");
  const u = new URL(req.url);
  const from = new Date(`${u.searchParams.get("from")}T00:00:00Z`);
  const to = new Date(`${u.searchParams.get("to")}T23:59:59Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return new Response("Ungültiger Zeitraum", { status: 400 });
  try {
    const r = await exportDatevForPeriod({ tenantId: ctx.tenantId, from, to });
    return new Response(new Uint8Array(r.csv), {
      headers: { "content-type": "text/csv; charset=windows-1252", "content-disposition": `attachment; filename="${r.fileName}"`, "cache-control": "private, no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Fehler", { status: 400 });
  }
}

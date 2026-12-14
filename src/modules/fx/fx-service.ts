import { prismaBase } from "../core/tenant-db";
import { appendAudit } from "../core/audit-service";
import { AppError } from "../core/errors";
import { assertCan, type ActorLike } from "../core/rbac";
import { FX_CURRENCIES, MAX_RATE_AGE_DAYS, isFxCurrency, parseEcbDaily } from "./fx";

export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Kesim tarihi için kur: ≤ tarih olan en yeni kayıt (aynı gün MANUAL öncelikli), en fazla MAX_RATE_AGE_DAYS eski; yoksa fx_rate_missing (belge kesilmez). */
export async function rateFor(tenantId: string, currency: string, on: Date): Promise<{ rate: number; rateDate: Date; source: string }> {
  if (!isFxCurrency(currency)) throw new AppError("fx_currency", { currency });
  const d = day(on);
  const rows = await prismaBase.fxRate.findMany({ where: { tenantId, currency, validOn: { lte: d } }, orderBy: { validOn: "desc" }, take: 6 });
  const newest = rows[0]?.validOn.getTime();
  const best = rows.filter((r) => r.validOn.getTime() === newest).sort((a, b) => (a.source === "MANUAL" ? -1 : 0) - (b.source === "MANUAL" ? -1 : 0))[0];
  if (!best || d.getTime() - best.validOn.getTime() > MAX_RATE_AGE_DAYS * 86400000) throw new AppError("fx_rate_missing", { currency });
  return { rate: best.rate, rateDate: best.validOn, source: best.source };
}

export async function setManualRate(a: { tenantId: string; actorId: string; actor: ActorLike; currency: string; rate: number; date: Date }) {
  assertCan(a.actor, "invoices:issue");
  if (!isFxCurrency(a.currency)) throw new AppError("fx_currency", { currency: a.currency });
  if (!(a.rate > 0.0001 && a.rate < 100000) || !Number.isFinite(a.rate)) throw new AppError("fx_rate_invalid");
  const d = day(a.date);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 86400000) throw new AppError("fx_rate_invalid");
  await prismaBase.$transaction(async (tx) => {
    const ex = await tx.fxRate.findFirst({ where: { tenantId: a.tenantId, currency: a.currency, validOn: d } });
    if (ex) await tx.fxRate.updateMany({ where: { id: ex.id, tenantId: a.tenantId }, data: { rate: a.rate, source: "MANUAL" } });
    else await tx.fxRate.create({ data: { tenantId: a.tenantId, currency: a.currency, rate: a.rate, validOn: d, source: "MANUAL" } });
    await appendAudit(tx, { tenantId: a.tenantId, actorId: a.actorId, action: "fx.manual", entity: "FxRate", entityId: `${a.currency}:${d.toISOString().slice(0, 10)}`, payload: { currency: a.currency, rate: a.rate } });
  });
}

/** ECB günlük kurunu, yabancı para siparişi olan tenant'lar için kaydeder (MANUAL aynı gün kaydı ezilmez). Ağ çağrısı enjekte edilebilir. */
export async function syncEcb(a: { fetchText?: (url: string) => Promise<string> } = {}) {
  const fetchText = a.fetchText ?? (async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw new Error(`ecb_http_${r.status}`); return r.text(); });
  const parsed = parseEcbDaily(await fetchText(ECB_URL));
  if (!parsed) throw new Error("ecb_parse");
  const tenants = new Set<string>();
  for (const o of await prismaBase.order.findMany({ where: { currency: { not: "EUR" } }, select: { tenantId: true }, distinct: ["tenantId"], take: 5000 })) tenants.add(o.tenantId);
  for (const r of await prismaBase.fxRate.findMany({ where: { source: "MANUAL" }, select: { tenantId: true }, distinct: ["tenantId"], take: 5000 })) tenants.add(r.tenantId);
  let written = 0;
  for (const tenantId of tenants) {
    for (const cur of FX_CURRENCIES) {
      const rate = parsed.rates[cur];
      if (!rate) continue;
      if (await prismaBase.fxRate.findFirst({ where: { tenantId, currency: cur, validOn: parsed.date } })) continue;
      await prismaBase.fxRate.create({ data: { tenantId, currency: cur, rate, validOn: parsed.date, source: "ECB" } });
      written++;
    }
  }
  return { date: parsed.date, tenants: tenants.size, written };
}

export async function pruneRates(now = new Date()) {
  await prismaBase.fxRate.deleteMany({ where: { validOn: { lt: new Date(now.getTime() - 800 * 86400000) } } });
}

/** rateFor + kur yoksa bir kez ECB senkronu dene (ilk yabancı para faturasında beklemeden). Ağ hatası sessizce yutulur; sonuç yine fx_rate_missing olur. */
export async function rateForOrSync(tenantId: string, currency: string, on: Date, sync: () => Promise<unknown> = () => syncEcb()) {
  try { return await rateFor(tenantId, currency, on); } catch (e) {
    if (!(e instanceof AppError) || e.code !== "fx_rate_missing") throw e;
    try { await sync(); } catch { /* çevrimdışı/ECB erişilemez */ }
    return rateFor(tenantId, currency, on);
  }
}

import { AppError } from "../core/errors";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismaBase } from "../core/tenant-db";
import type { Storage } from "../core/storage";
import { appendAudit } from "../core/audit-service";
import { receivableAccount, revenueAccount, type AccountOverrides } from "../accounting/accounts";
import { buildInvoiceDraft, sumLines } from "./builder";
import { buildAdvanceLines, buildDeductionLines, type PriorAdvance } from "./advance";
import { formatNumber } from "./format";
import { carryPrefix } from "../core/numbering";
import { renderInvoicePdf, type FacturXEmbedder } from "./pdf";
import { determineScheme } from "./tax";
import type { EInvoiceFormat, InvoiceDraft, Party, Seller } from "./types";
import { checkVies } from "./vies";
import { chooseFormat } from "./choose-format";
import { buildPartialCreditLines, type PartialSelection } from "./storno";
import { buildCiiXml } from "./xml-cii";
import { emitEvent } from "../webhooks/service";
import { rateForOrSync } from "../fx/fx-service";
import { toEurCents } from "../fx/fx";
import { allocate } from "./advance";

export interface IssueDeps {
  wormStorage: Storage; // Object Lock (compliance, 10 yıl) bucket'ı; silme API'si yok
  embedder?: FacturXEmbedder; // yoksa ZUGFeRD yerine XRechnung üretilir
  now?: () => Date;
}

type Fx = { rate: number; rateDate: Date };
/** Yabancı para: kur + EUR karşılıkları taslağa eklenir (KDV EUR olarak da bildirilir). */
function withFx(d: InvoiceDraft, fx: Fx | null): InvoiceDraft {
  return fx ? { ...d, fx: { rate: fx.rate, rateDate: fx.rateDate, taxCentsEur: toEurCents(d.taxCents, fx.rate), grossCentsEur: toEurCents(d.grossCents, fx.rate) } } : d;
}

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export interface LiveInvoice { id: string; isAdvance: boolean; grossCents: number; credited: number; number: string | null; issueDate: Date | null; lines: { taxRateBp: number; netCents: number; taxCents: number }[] }

interface PersistArgs {
  tenantId: string;
  actorId: string;
  kind: "INVOICE" | "CREDIT_NOTE";
  isAdvance?: boolean;
  orderId?: string | null;
  customerId?: string | null;
  correctsInvoiceId?: string;
  issueDate: Date;
  format: EInvoiceFormat;
  buildDraft: (number: string) => InvoiceDraft;
  /** Verilirse varsayılan 'tek Storno' korumasının yerine geçer (kısmi iade için kalan adet kontrolü). */
  guard?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** INVOICE için: seri kilidi altında, siparişin geçerli (tam iade edilmemiş) faturaları ile çağrılır (avans tutarı/düşümü burada hesaplanır). */
  invoiceGuard?: (tx: Prisma.TransactionClient, live: LiveInvoice[]) => Promise<void>;
  deps: IssueDeps;
}

/**
 * Tek transaction: seri kilidi → numara → artefakt üretimi → WORM yükleme → Invoice(ISSUED) + satırlar → defter → audit.
 * Fatura doğrudan ISSUED eklenir (UPDATE gerekmez; GoBD tetikleyicisi UPDATE'i yasaklar).
 * Tasarım notu: seri satırı kilitli kalırken PDF/XML üretilir ve S3'e yazılır; bu, tenant başına faturaları
 * seri hale getirir (kesintisiz numara için bilinçli bedel). Commit başarısız olursa numara geri alınır, S3'teki
 * nesne yetim kalır ama referanssızdır (anahtarda benzersiz id var).
 */
async function persistDocument(a: PersistArgs) {
  const r = await persistDocumentTx(a);
  // Commit sonrası (kuyruk boşsa/hatalıysa fatura etkilenmez; emitEvent asla fırlatmaz)
  if (a.kind === "INVOICE") await emitEvent({ tenantId: a.tenantId, type: "invoice.issued", entityId: r.invoiceId, data: { invoiceId: r.invoiceId, number: r.number, orderId: a.orderId ?? null } });
  return r;
}

async function persistDocumentTx(a: PersistArgs) {
  const { tenantId, deps } = a;
  const year = a.issueDate.getUTCFullYear();
  const id = randomUUID();

  return prismaBase.$transaction(
    async (tx) => {
      // 1) Seri kilidi (yoksa oluştur)
      const prefix = await carryPrefix(tx, tenantId, a.kind);
      await tx.numberSeries.upsert({
        where: { tenantId_kind_year: { tenantId, kind: a.kind, year } },
        update: {},
        create: { tenantId, kind: a.kind, year, prefix },
      });
      const rows = await tx.$queryRaw<{ prefix: string; nextNumber: number }[]>`
        SELECT "prefix", "nextNumber" FROM "NumberSeries"
        WHERE "tenantId" = ${tenantId} AND "kind"::text = ${a.kind} AND "year" = ${year} FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new Error("Numara serisi kilitlenemedi");
      const number = formatNumber(row.prefix, year, row.nextNumber);
      await tx.numberSeries.updateMany({
        where: { tenantId, kind: a.kind, year },
        data: { nextNumber: { increment: 1 } },
      });

      // 2) Mükerrer fatura / Storno koruması (seri kilidi altında olduğu için yarış yok)
      if (a.kind === "INVOICE" && a.orderId) {
        // Bir fatura, alacak dekontlarının toplamı brütünü karşılayana kadar "geçerli" sayılır (kısmi iade yeniden faturalamaya izin vermez)
        const invs = await tx.invoice.findMany({ where: { tenantId, orderId: a.orderId, kind: "INVOICE" }, select: { id: true, isAdvance: true, grossCents: true, number: true, issueDate: true, lines: { select: { taxRateBp: true, netCents: true, taxCents: true } }, corrections: { select: { grossCents: true } } } });
        const live: LiveInvoice[] = invs.map((i) => ({ id: i.id, isAdvance: i.isAdvance, grossCents: i.grossCents, credited: i.corrections.reduce((s, c) => s - c.grossCents, 0), number: i.number, issueDate: i.issueDate, lines: i.lines })).filter((i) => i.credited < i.grossCents);
        // Nihai (avans olmayan) geçerli fatura varsa ne ikinci nihai fatura ne de yeni avans kesilebilir
        if (live.some((i) => !i.isAdvance)) throw new AppError("order_already_invoiced");
        if (a.invoiceGuard) await a.invoiceGuard(tx, live);
      }
      if (a.kind === "CREDIT_NOTE" && a.guard) await a.guard(tx);
      else if (a.kind === "CREDIT_NOTE" && a.correctsInvoiceId) {
        const done = await tx.invoice.count({ where: { tenantId, correctsInvoiceId: a.correctsInvoiceId } });
        if (done > 0) throw new AppError("storno_done");
      }

      // 3) Artefaktlar
      const draft = a.buildDraft(number);
      const lt = await tx.tenant.findFirst({ where: { id: tenantId }, select: { pdfAccent: true, pdfFooter: true, pdfLogo: true } });
      const layout = lt ? { accent: lt.pdfAccent, footer: lt.pdfFooter, logo: lt.pdfLogo } : undefined;
      let pdf: Uint8Array | undefined;
      let xml: string | undefined;
      if (a.format === "NONE") {
        pdf = await renderInvoicePdf(draft, number, layout);
      } else {
        const profile = a.format === "ZUGFERD" ? "ZUGFERD" : "XRECHNUNG";
        xml = buildCiiXml(draft, number, profile);
        const plain = await renderInvoicePdf(draft, number, layout);
        if (a.format === "ZUGFERD") {
          if (!deps.embedder) throw new AppError("zugferd_embedder");
          pdf = await deps.embedder.embed(plain, xml);
        } else {
          pdf = plain; // XRechnung'ta asıl belge XML'dir; PDF görsel kopyadır
        }
      }

      const base = `${tenantId}/invoices/${year}/${number}-${id}`;
      const pdfKey = `${base}.pdf`;
      await deps.wormStorage.put(pdfKey, pdf, "application/pdf");
      let xmlKey: string | undefined;
      if (xml) {
        xmlKey = `${base}.xml`;
        await deps.wormStorage.put(xmlKey, Buffer.from(xml, "utf8"), "application/xml");
      }
      const contentSha256 = sha256((xml ?? "") + sha256(pdf));

      // 4) Fatura + satırlar (doğrudan ISSUED)
      await tx.invoice.create({
        data: {
          id, tenantId, orderId: a.orderId ?? null, customerId: a.customerId ?? null,
          kind: a.kind, isAdvance: !!a.isAdvance, status: "ISSUED", number, correctsInvoiceId: a.correctsInvoiceId ?? null,
          issueDate: draft.issueDate, deliveryDate: draft.deliveryDate, dueDate: draft.dueDate,
          currency: draft.currency, taxScheme: draft.taxScheme,
          fxRate: draft.fx?.rate ?? null, fxRateDate: draft.fx?.rateDate ?? null, taxCentsEur: draft.fx?.taxCentsEur ?? null, grossCentsEur: draft.fx?.grossCentsEur ?? null,
          netCents: draft.netCents, taxCents: draft.taxCents, grossCents: draft.grossCents, paidCents: draft.paidCents,
          sellerSnapshot: draft.seller as unknown as Prisma.InputJsonValue,
          buyerSnapshot: draft.buyer as unknown as Prisma.InputJsonValue,
          buyerReference: draft.buyerReference, reason: draft.reason ?? null,
          eInvoiceFormat: a.format, pdfStorageKey: pdfKey, xmlStorageKey: xmlKey ?? null, contentSha256,
          lines: {
            create: draft.lines.map((l) => ({
              position: l.position, sku: l.sku ?? null, description: l.description, quantity: l.quantity,
              unitNetCents: l.unitNetCents, taxRateBp: l.taxRateBp, netCents: l.netCents, taxCents: l.taxCents,
            })),
          },
        },
      });

      // 5) Defter: gelir hesabı grubu başına brüt tutar (otomatik KDV hesapları → BU-Schlüssel yok)
      const tenant = await tx.tenant.findFirst({ where: { id: tenantId }, select: { chartOfAccounts: true, accountOverrides: true } });
      const chart = tenant?.chartOfAccounts ?? "SKR03";
      const ov = (tenant?.accountOverrides ?? null) as AccountOverrides;
      const receivable = receivableAccount(chart, ov);
      const byAccount = new Map<string, number>();
      const signed = a.kind === "INVOICE"; // Schlussrechnung'da negatif düşüm satırları işaretli toplanır; Gutschrift eski davranış (mutlak, H)
      for (const l of draft.lines) {
        const acc = revenueAccount(chart, draft.taxScheme, l.taxRateBp, ov);
        const g = l.netCents + l.taxCents;
        byAccount.set(acc, (byAccount.get(acc) ?? 0) + (signed ? g : Math.abs(g)));
      }
      const text = `${a.kind === "INVOICE" ? (a.isAdvance ? "Anzahlungsrechnung" : "Rechnung") : "Gutschrift"} ${number}`;
      let entries = [...byAccount].filter(([, g]) => g !== 0).map(([acc, g]) => ({ acc, gross: g, amount: Math.abs(g) }));
      if (draft.fx) {
        // Defter EUR: yabancı brüt tutarlar, belgenin EUR brütüne en büyük kalan yöntemiyle dağıtılır (toplam birebir tutar)
        const alloc = allocate(Math.abs(draft.fx.grossCentsEur), entries.map((e) => Math.abs(e.gross)));
        entries = entries.map((e, i) => ({ ...e, amount: alloc[i]! }));
      }
      for (const e of entries) {
        await tx.ledgerEntry.create({
          data: {
            tenantId, bookingDate: draft.issueDate, account: receivable, counterAccount: e.acc,
            amountCents: BigInt(e.amount), debitCredit: a.kind === "INVOICE" && e.gross > 0 ? "S" : "H",
            text, documentRef: number, invoiceId: id,
          },
        });
      }

      // 6) Denetim izi (aynı transaction)
      await appendAudit(tx, {
        tenantId, actorId: a.actorId,
        action: a.kind === "INVOICE" ? "invoice.issued" : "invoice.storno",
        entity: "Invoice", entityId: id,
        payload: { number, kind: a.kind, grossCents: draft.grossCents, ...(draft.fx ? { currency: draft.currency, fxRate: draft.fx.rate, grossCentsEur: draft.fx.grossCentsEur } : {}), contentSha256, format: a.format, correctsInvoiceId: a.correctsInvoiceId ?? null },
      });

      return { invoiceId: id, number, format: a.format, pdfKey, xmlKey: xmlKey ?? null };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

/** Siparişten satıcı/alıcı/vergi rejimi bağlamını kurar (fatura ve diğer belgeler ortak kullanır). VIES ağ çağrısı burada. */
export async function prepareOrderContext(args: { tenantId: string; orderId: string; now: Date }) {
  const { tenantId, now } = args;
  const [tenant, order] = await Promise.all([
    prismaBase.tenant.findFirst({ where: { id: tenantId } }),
    prismaBase.order.findFirst({ where: { id: args.orderId, tenantId }, include: { items: true, customer: true } }),
  ]);
  if (!tenant || !order) throw new AppError("not_found");
  const addr = tenant.address as { line1?: string; postalCode?: string; city?: string } | null;
  if (!addr?.line1 || !addr.postalCode || !addr.city) throw new AppError("company_address");

  const ship = order.shippingAddress as { line1: string; postalCode: string; city: string; country: string; name?: string };
  const cust = order.customer;
  const bill = (cust?.billingAddress ?? ship) as typeof ship;
  const sellerCountry = tenant.country;

  // VIES: yalnızca yurt dışı AB işletmesi ve henüz doğrulanmamışsa
  let vatValid = !!cust?.vatIdVerifiedAt;
  if (cust?.vatId && !vatValid && ship.country !== sellerCountry) {
    const r = await checkVies(cust.vatId);
    if (r.valid === true) {
      vatValid = true;
      await prismaBase.customer.updateMany({ where: { id: cust.id, tenantId }, data: { vatIdVerifiedAt: now } });
    }
  }

  const scheme = determineScheme({
    sellerCountry,
    buyerCountry: ship.country,
    buyerIsBusiness: !!(cust?.vatId || cust?.company),
    buyerVatIdValid: vatValid,
    ossEnabled: tenant.ossEnabled,
    smallBusiness: tenant.smallBusiness,
  });

  const seller: Seller = {
    name: tenant.legalName ?? tenant.name, line1: addr.line1, postalCode: addr.postalCode, city: addr.city, country: sellerCountry,
    vatId: tenant.vatId ?? undefined, taxNumber: tenant.taxNumber ?? undefined, iban: tenant.iban ?? undefined, bic: tenant.bic ?? undefined,
    contactName: tenant.contactName ?? undefined, phone: tenant.contactPhone ?? undefined, email: tenant.contactEmail ?? undefined,
  };
  const buyer: Party = {
    name: cust?.name ?? ship.name ?? "Unbekannt", company: cust?.company ?? undefined,
    line1: bill.line1, postalCode: bill.postalCode, city: bill.city, country: bill.country || ship.country,
    vatId: vatValid || scheme === "STANDARD" ? cust?.vatId ?? undefined : undefined,
    email: cust?.email ?? undefined, leitwegId: cust?.leitwegId ?? undefined,
  };

  return { tenant, order, cust, seller, buyer, scheme };
}

/** Siparişten fatura. */
export async function issueInvoiceForOrder(args: { tenantId: string; actorId: string; orderId: string; deps: IssueDeps }) {
  const { tenantId, deps } = args;
  const now = (deps.now ?? (() => new Date()))();
  const { tenant, order, cust, seller, buyer, scheme } = await prepareOrderContext({ tenantId, orderId: args.orderId, now });

  const format = chooseFormat(buyer, !!deps.embedder);
  const fx = order.currency !== "EUR" ? await rateForOrSync(tenantId, order.currency, now) : null;
  let advances: PriorAdvance[] = [];
  return persistDocument({
    tenantId, actorId: args.actorId, kind: "INVOICE", orderId: order.id, customerId: cust?.id ?? null,
    issueDate: now, format, deps,
    invoiceGuard: async (_tx, live) => {
      const adv = live.filter((i) => i.isAdvance);
      if (adv.some((i) => i.credited > 0)) throw new AppError("advance_partial_credit"); // kısmen iade edilmiş avans: elle çözülmeli
      advances = adv.map((i) => ({ number: i.number!, issueDate: i.issueDate!, lines: i.lines })).sort((x, y) => x.issueDate.getTime() - y.issueDate.getTime());
    },
    buildDraft: () => {
      const base = buildInvoiceDraft({
        order: {
          orderNumber: order.orderNumber, currency: order.currency, shippingCents: order.shippingCents, placedAt: order.placedAt,
          items: order.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBp: i.taxRateBp })),
        },
        scheme, seller, buyer, issueDate: now, paymentTermsDays: tenant.paymentTermsDays, paid: order.paymentStatus === "PAID",
      });
      if (!advances.length) return withFx(base, fx);
      const lines = [...base.lines, ...buildDeductionLines(advances, base.lines.length + 1)];
      const t = sumLines(lines);
      return withFx({ ...base, lines, ...t, paidCents: order.paymentStatus === "PAID" ? t.grossCents : 0, precedingInvoices: advances.map((x) => ({ number: x.number, date: x.issueDate })) }, fx);
    },
  });
}

/** Anzahlungsrechnung (avans faturası): gerçek vergi belgesi — fatura serisinden numara alır, KDV avans tahsilinde doğar. Yüzde (bp) veya brüt tutar; toplam avanslar sipariş brütünü aşamaz. */
export async function issueAdvanceInvoice(args: { tenantId: string; actorId: string; orderId: string; percentBp?: number; grossCents?: number; deps: IssueDeps }) {
  const { tenantId, deps } = args;
  const now = (deps.now ?? (() => new Date()))();
  const { tenant, order, cust, seller, buyer, scheme } = await prepareOrderContext({ tenantId, orderId: args.orderId, now });
  if (order.currency !== "EUR") throw new AppError("advance_currency"); // yabancı para avansı + kur farkı henüz desteklenmiyor
  const full = buildInvoiceDraft({
    order: {
      orderNumber: order.orderNumber, currency: order.currency, shippingCents: order.shippingCents, placedAt: order.placedAt,
      items: order.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBp: i.taxRateBp })),
    },
    scheme, seller, buyer, issueDate: now, paymentTermsDays: tenant.paymentTermsDays, paid: false,
  });
  const total = full.grossCents;
  let gross: number;
  if (args.grossCents !== undefined) gross = args.grossCents;
  else if (args.percentBp !== undefined && Number.isInteger(args.percentBp) && args.percentBp >= 100 && args.percentBp <= 9900) gross = Math.round((total * args.percentBp) / 10000);
  else throw new AppError("advance_amount");
  if (!Number.isInteger(gross) || gross < 1) throw new AppError("advance_amount");
  if (gross > total) throw new AppError("advance_exceeds");

  const format = chooseFormat(buyer, !!deps.embedder);
  return persistDocument({
    tenantId, actorId: args.actorId, kind: "INVOICE", isAdvance: true, orderId: order.id, customerId: cust?.id ?? null,
    issueDate: now, format, deps,
    invoiceGuard: async (_tx, live) => {
      const used = live.filter((i) => i.isAdvance).reduce((s, i) => s + i.grossCents, 0);
      if (used + gross > total) throw new AppError("advance_exceeds");
    },
    buildDraft: () => {
      const lines = buildAdvanceLines({ orderNumber: order.orderNumber, currency: order.currency, shippingCents: order.shippingCents, placedAt: order.placedAt, items: order.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxRateBp: i.taxRateBp })) }, scheme, gross);
      const t = sumLines(lines);
      return { ...full, lines, ...t, paidCents: 0, isAdvance: true, deliveryDate: now };
    },
  });
}

/** Storno: orijinale dokunmaz; ters işaretli Gutschrift keser. */
export async function stornoInvoice(args: { tenantId: string; actorId: string; invoiceId: string; reason: string; deps: IssueDeps }) {
  const { tenantId, deps } = args;
  const now = (deps.now ?? (() => new Date()))();
  const orig = await prismaBase.invoice.findFirst({ where: { id: args.invoiceId, tenantId }, include: { lines: true } });
  if (!orig || orig.kind !== "INVOICE" || orig.status !== "ISSUED" || !orig.number) throw new AppError("storno_invalid");
  if (!args.reason.trim()) throw new AppError("storno_reason");

  const seller = orig.sellerSnapshot as unknown as Seller;
  const buyer = orig.buyerSnapshot as unknown as Party;
  const format = chooseFormat(buyer, !!deps.embedder);
  const origNumber = orig.number;

  return persistDocument({
    tenantId, actorId: args.actorId, kind: "CREDIT_NOTE", orderId: orig.orderId, customerId: orig.customerId,
    correctsInvoiceId: orig.id, issueDate: now, format, deps,
    buildDraft: () => ({
      kind: "CREDIT_NOTE",
      currency: orig.currency, taxScheme: orig.taxScheme,
      lines: orig.lines.map((l) => ({
        position: l.position, sku: l.sku ?? undefined, description: l.description, quantity: -l.quantity,
        unitNetCents: l.unitNetCents, netCents: -l.netCents, taxRateBp: l.taxRateBp, taxCents: -l.taxCents,
      })),
      netCents: -orig.netCents, taxCents: -orig.taxCents, grossCents: -orig.grossCents, paidCents: 0,
      issueDate: now, deliveryDate: now, dueDate: now, seller, buyer,
      buyerReference: orig.buyerReference ?? origNumber, correctsNumber: origNumber, reason: args.reason,
      // Yabancı para: orijinalin kuru ve EUR tutarları aynen tersine (defter tam sıfırlanır)
      ...(orig.fxRate && orig.fxRateDate && orig.taxCentsEur !== null && orig.grossCentsEur !== null ? { fx: { rate: orig.fxRate, rateDate: orig.fxRateDate, taxCentsEur: -orig.taxCentsEur, grossCentsEur: -orig.grossCentsEur } } : {}),
    }),
  });
}

/** Kısmi Storno: seçilen satır/adetler için alacak dekontu. Aynı faturaya birden çok kısmi dekont kesilebilir; toplam orijinali aşamaz. */
export async function partialCreditNote(args: {
  tenantId: string; actorId: string; invoiceId: string; reason: string; picks: PartialSelection[]; deps: IssueDeps;
}) {
  const { tenantId, deps } = args;
  const now = (deps.now ?? (() => new Date()))();
  const orig = await prismaBase.invoice.findFirst({ where: { id: args.invoiceId, tenantId }, include: { lines: true } });
  if (!orig || orig.kind !== "INVOICE" || orig.status !== "ISSUED" || !orig.number) throw new AppError("storno_invalid");
  if (!args.reason.trim()) throw new AppError("storno_reason");
  const seller = orig.sellerSnapshot as unknown as Seller;
  const buyer = orig.buyerSnapshot as unknown as Party;
  const origNumber = orig.number;
  const format = chooseFormat(buyer, !!deps.embedder);

  let computed: ReturnType<typeof buildPartialCreditLines> | undefined;
  return persistDocument({
    tenantId, actorId: args.actorId, kind: "CREDIT_NOTE", orderId: orig.orderId, customerId: orig.customerId,
    correctsInvoiceId: orig.id, issueDate: now, format, deps,
    guard: async (tx) => {
      // seri kilidi altında: önceki alacak dekontlarının satır toplamları
      const prev = await tx.invoiceLine.findMany({ where: { invoice: { tenantId, correctsInvoiceId: orig.id } } });
      const credited = new Map<number, { quantity: number; netCents: number }>();
      for (const l of prev) {
        const c = credited.get(l.position) ?? { quantity: 0, netCents: 0 };
        credited.set(l.position, { quantity: c.quantity - l.quantity, netCents: c.netCents - l.netCents });
      }
      computed = buildPartialCreditLines(orig.lines, credited, args.picks);
    },
    buildDraft: () => withFx({
      kind: "CREDIT_NOTE", currency: orig.currency, taxScheme: orig.taxScheme,
      lines: computed!.lines, netCents: computed!.netCents, taxCents: computed!.taxCents, grossCents: computed!.grossCents, paidCents: 0,
      issueDate: now, deliveryDate: now, dueDate: now, seller, buyer,
      buyerReference: orig.buyerReference ?? origNumber, correctsNumber: origNumber, reason: args.reason,
    }, orig.fxRate && orig.fxRateDate ? { rate: orig.fxRate, rateDate: orig.fxRateDate } : null),
  });
}

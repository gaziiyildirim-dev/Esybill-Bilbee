/* Canlı doğrulama (smoke test): GERÇEK Postgres + MinIO/S3 gerektirir. `npm run smoke`
 * Birim testlerinin (bellek içi mock) göremediği şeyleri sınar: Prisma sorguları, advisory lock, DB trigger'ları, WORM yükleme.
 * Güvenli: her çalıştırmada yeni bir e-posta/şirket açar; mevcut verilere dokunmaz. */
import { prismaBase } from "../src/modules/core/tenant-db";
import { registerAccount, login, verifyMfa, beginMfaEnrollment, confirmMfaEnrollment, resolveSession } from "../src/modules/auth/auth-service";
import { hotp, stepOf } from "../src/modules/auth/totp";
import { issueInvoiceForOrder } from "../src/modules/invoicing/issue";
import { S3Storage } from "../src/modules/core/storage";
import { verifyChain } from "../src/modules/core/audit";
import { saveSupplier, setSupplierPrice, createDraftsFromSuggestions, markOrdered, receiveOrder } from "../src/modules/purchasing/purchasing-service";
import { reportFailure, reportSuccess } from "../src/modules/ops/incident-service";

let fails = 0;
async function step(name: string, fn: () => Promise<unknown>) {
  const t = Date.now();
  try { await fn(); console.log(`  ✅ ${name} (${Date.now() - t} ms)`); }
  catch (e) { fails++; console.log(`  ❌ ${name}\n     ${e instanceof Error ? e.message : String(e)}`); }
}
const ok = (c: unknown, msg: string) => { if (!c) throw new Error(msg); };

async function main() {
  for (const k of ["DATABASE_URL", "S3_BUCKET_INVOICES", "ENCRYPTION_KEY"]) if (!process.env[k]) { console.error(`Eksik ortam değişkeni: ${k}`); process.exit(2); }
  const stamp = Date.now();
  const email = `smoke+${stamp}@example.test`, password = "Smoke Test Pass 42!";
  const ctx: { tenantId?: string; userId?: string; secret?: string; orderId?: string; poId?: string; invoiceId?: string } = {};
  console.log(`Smoke test — ${email}`);

  await step("DB bağlantısı + şema", async () => { await prismaBase.$queryRaw`SELECT 1`; await prismaBase.tenant.count(); });
  await step("Kayıt (şirket + OWNER + depo + numara serileri)", async () => {
    const r = await registerAccount({ email, password, name: "Smoke", companyName: `Smoke GmbH ${stamp}`, country: "DE" });
    ctx.tenantId = r.tenantId; ctx.userId = r.userId;
    ok(await prismaBase.warehouse.findFirst({ where: { tenantId: r.tenantId, isDefault: true } }), "varsayılan depo yok");
  });
  if (!ctx.tenantId || !ctx.userId) { console.log("Kayıt başarısız; devam edilemiyor."); process.exit(1); }
  const tenantId = ctx.tenantId, userId = ctx.userId;

  await step("Yanlış parola reddedilir", async () => {
    let threw = false; try { await login({ email, password: "yanlis-parola-123" }); } catch { threw = true; }
    ok(threw, "yanlış parola kabul edildi");
  });
  await step("Giriş + oturum çözümleme", async () => {
    const s = await login({ email, password }); ok(!s.mfaRequired, "MFA beklenmiyordu");
    const r = await resolveSession(s.token); ok(r, "oturum çözülemedi");
  });
  await step("MFA: kurulum → onay → giriş → 2. adım (replay korumalı)", async () => {
    const { secret } = await beginMfaEnrollment(userId); ctx.secret = secret;
    const step0 = stepOf(Date.now());
    const { recoveryCodes } = await confirmMfaEnrollment({ userId, code: hotp(secret, step0) });
    ok(recoveryCodes.length === 8, "8 kurtarma kodu bekleniyordu");
    const s = await login({ email, password }); ok(s.mfaRequired, "MFA istenmedi");
    let replay = false; try { await verifyMfa({ sessionToken: s.token, code: hotp(secret, step0) }); } catch { replay = true; }
    ok(replay, "aynı TOTP kodu ikinci kez kabul edildi (replay)");
    await verifyMfa({ sessionToken: s.token, code: hotp(secret, step0 + 1) });
  });

  await step("Şirket adresi + ürün + stok + sipariş", async () => {
    await prismaBase.tenant.update({ where: { id: tenantId }, data: { legalName: `Smoke GmbH ${stamp}`, vatId: "DE123456789", address: { line1: "Musterweg 1", postalCode: "10115", city: "Berlin" }, iban: "DE02120300000000202051", contactEmail: "info@example.test" } });
    const wh = await prismaBase.warehouse.findFirstOrThrow({ where: { tenantId, isDefault: true } });
    const p = await prismaBase.product.create({ data: { tenantId, sku: "SMK-1", name: "Smoke Tasse", priceCents: 1999, minStock: 10, weightGrams: 300 } });
    await prismaBase.stockLevel.create({ data: { tenantId, productId: p.id, warehouseId: wh.id, onHand: 2 } });
    const o = await prismaBase.order.create({ data: {
      tenantId, orderNumber: `SMK-${stamp}`, externalId: String(stamp), shippingCents: 499, totalCents: 2 * 1999 + 499, paymentStatus: "PAID", placedAt: new Date(),
      shippingAddress: { name: "Kunde", line1: "Hauptstr. 1", postalCode: "50667", city: "Köln", country: "DE" },
      items: { create: [{ sku: "SMK-1", name: "Smoke Tasse", quantity: 2, unitPriceCents: 1999, taxRateBp: 1900, productId: p.id }] },
    } });
    ctx.orderId = o.id;
  });

  const worm = new S3Storage(process.env.S3_BUCKET_INVOICES!);
  await step("Fatura kes: PDF/XML WORM bucket'a yazılır, tekrar okunur", async () => {
    const r = await issueInvoiceForOrder({ tenantId, actorId: userId, orderId: ctx.orderId!, deps: { wormStorage: worm } });
    ctx.invoiceId = r.invoiceId;
    ok(/\d/.test(r.number), "fatura numarası yok");
    const pdf = await worm.get(r.pdfKey); ok(pdf.length > 1000 && Buffer.from(pdf.slice(0, 4)).toString() === "%PDF", "PDF okunamadı/geçersiz");
  });
  await step("Aynı sipariş için ikinci fatura engellenir (idempotency)", async () => {
    let threw = false; try { await issueInvoiceForOrder({ tenantId, actorId: userId, orderId: ctx.orderId!, deps: { wormStorage: worm } }); } catch { threw = true; }
    ok(threw, "aynı siparişe ikinci fatura kesildi");
  });
  await step("GoBD: kesilmiş fatura UPDATE/DELETE → DB trigger reddeder", async () => {
    let upd = false, del = false;
    try { await prismaBase.$executeRaw`UPDATE "Invoice" SET "netCents" = 1 WHERE id = ${ctx.invoiceId}`; } catch { upd = true; }
    try { await prismaBase.$executeRaw`DELETE FROM "Invoice" WHERE id = ${ctx.invoiceId}`; } catch { del = true; }
    ok(upd && del, "trigger yok: önce `npm run db:immutability` çalıştırın");
  });
  await step("GoBD: AuditLog UPDATE → trigger reddeder", async () => {
    let threw = false; try { await prismaBase.$executeRaw`UPDATE "AuditLog" SET action = 'x' WHERE "tenantId" = ${tenantId}`; } catch { threw = true; }
    ok(threw, "AuditLog değiştirilebiliyor");
  });
  await step("Denetim zinciri (hash) bütün", async () => {
    const rows = await prismaBase.auditLog.findMany({ where: { tenantId }, orderBy: { id: "asc" } });
    ok(rows.length > 0, "denetim kaydı yok");
    const v = verifyChain(rows.map((r) => ({ prevHash: r.prevHash, hash: r.hash, payload: r.payload })));
    ok(v.ok, `zincir ${"brokenAt" in v ? v.brokenAt : "?"}. kayıtta bozuk`);
  });

  await step("Satın alma: tedarikçi → öneri → taslak → sipariş → mal kabul → stok artar", async () => {
    const s = await saveSupplier({ tenantId, actorId: userId, name: "Smoke Lieferant", leadTimeDays: 7 });
    const sup = s.id;
    await setSupplierPrice({ tenantId, actorId: userId, supplierId: sup, sku: "SMK-1", priceCents: 600, minOrderQty: 6 });
    const d = await createDraftsFromSuggestions({ tenantId, actorId: userId }); ok(d.created.length === 1, `1 taslak bekleniyordu, ${d.created.length}`);
    const d2 = await createDraftsFromSuggestions({ tenantId, actorId: userId }); ok(d2.created.length === 0, "çift taslak üretildi (gelen mal sayılmıyor)");
    const po = await prismaBase.purchaseOrder.findFirstOrThrow({ where: { tenantId }, include: { items: true } }); ctx.poId = po.id;
    await markOrdered({ tenantId, actorId: userId, id: po.id });
    const it = po.items[0]!; await receiveOrder({ scope: null, tenantId, actorId: userId, id: po.id, lines: [{ itemId: it.id, qty: it.quantity }] });
    const st = await prismaBase.stockLevel.findFirstOrThrow({ where: { tenantId, product: { sku: "SMK-1" } } });
    ok(st.onHand === 2 + it.quantity, `stok ${st.onHand}, beklenen ${2 + it.quantity}`);
    let twice = false; try { await receiveOrder({ scope: null, tenantId, actorId: userId, id: po.id, lines: [{ itemId: it.id, qty: 1 }] }); } catch { twice = true; }
    ok(twice, "tamamlanmış siparişe tekrar mal kabul yapıldı");
  });

  await step("Olay motoru: ağ hatası → OPEN (yeniden dene) · yetki hatası → NEEDS_HUMAN · başarı → RESOLVED", async () => {
    await reportFailure({ tenantId, kind: "CHANNEL_SYNC", entityId: "smoke-a", error: new Error("ECONNRESET socket hang up") });
    await reportFailure({ tenantId, kind: "CHANNEL_SYNC", entityId: "smoke-b", error: new Error("401 Unauthorized invalid token") });
    const a = await prismaBase.incident.findFirstOrThrow({ where: { tenantId, entityId: "smoke-a" } });
    const b = await prismaBase.incident.findFirstOrThrow({ where: { tenantId, entityId: "smoke-b" } });
    ok(a.status === "OPEN" && a.nextRetryAt, `a.status=${a.status}`); ok(b.status === "NEEDS_HUMAN", `b.status=${b.status}`);
    ok(await reportSuccess({ tenantId, kind: "CHANNEL_SYNC", entityId: "smoke-a" }), "çözülmedi");
    ok((await prismaBase.incident.findFirstOrThrow({ where: { id: a.id } })).status === "RESOLVED", "RESOLVED değil");
  });

  await step("Kiracı izolasyonu: başka şirketin verisi görünmez", async () => {
    const other = await registerAccount({ email: `smoke2+${stamp}@example.test`, password, companyName: `Other GmbH ${stamp}` });
    const { tenantDb } = await import("../src/modules/core/tenant-db");
    const mine = await tenantDb(other.tenantId).order.findMany();
    ok(mine.length === 0, "başka kiracının siparişleri görünüyor!");
    ok((await tenantDb(tenantId).order.findMany()).length === 1, "kendi siparişi görünmüyor");
  });

  console.log(fails ? `\n❌ ${fails} adım başarısız` : "\n✅ Tüm adımlar geçti");
  await prismaBase.$disconnect();
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });

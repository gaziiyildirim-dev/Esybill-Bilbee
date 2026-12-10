/* Geliştirme verisi: demo şirket + ürünler + farklı senaryolu siparişler. `npm run db:seed` */
import { PrismaClient } from "@prisma/client";
import { registerTenant } from "../src/modules/core/tenant-service";

const prisma = new PrismaClient();

async function main() {
  if (await prisma.user.findUnique({ where: { authId: "dev-owner" } })) {
    console.log("Seed zaten çalıştırılmış.");
    return;
  }
  const { tenantId } = await registerTenant({
    authId: "dev-owner", email: "owner@demo.test", userName: "Demo Inhaber", companyName: "Demo Shop GmbH", country: "DE",
  });
  await prisma.tenant.update({
    where: { id: tenantId },
    data: {
      legalName: "Demo Shop GmbH", vatId: "DE123456789", address: { line1: "Musterweg 1", postalCode: "10115", city: "Berlin" },
      iban: "DE02120300000000202051", contactName: "Erika Muster", contactPhone: "+49301234567", contactEmail: "info@demo.test",
      ossEnabled: true, datevConsultantNo: 29098, datevClientNo: 55003,
    },
  });
  const acc = await prisma.user.create({ data: { authId: "dev-steuerberater", email: "stb@kanzlei.test", name: "Steuerberater" } });
  await prisma.membership.create({ data: { tenantId, userId: acc.id, role: "ACCOUNTANT_READONLY" } });

  const channel = await prisma.channel.create({ data: { tenantId, type: "SHOPIFY", name: "demo.myshopify.com", externalShopId: "demo.myshopify.com" } });
  const wh = await prisma.warehouse.findFirstOrThrow({ where: { tenantId, isDefault: true } });

  const products = [
    { sku: "TASSE-01", name: "Keramiktasse", price: 1999, w: 350, hs: "69120083", on: 40 },
    { sku: "TELLER-02", name: "Speiseteller", price: 2499, w: 600, hs: "69120083", on: 25 },
    { sku: "BUCH-03", name: "Kochbuch", price: 2900, w: 800, hs: "49019900", on: 5, bp: 700 },
  ];
  const pid: Record<string, string> = {};
  for (const p of products) {
    const row = await prisma.product.create({
      data: { tenantId, sku: p.sku, name: p.name, priceCents: p.price, weightGrams: p.w, hsCode: p.hs, originCountry: "DE" },
    });
    pid[p.sku] = row.id;
    await prisma.stockLevel.create({ data: { tenantId, productId: row.id, warehouseId: wh.id, onHand: p.on } });
  }

  const mk = async (n: number, country: string, city: string, zip: string, company: string | null, vat: string | null, items: [string, number, number][]) => {
    const total = items.reduce((s, [sku, q]) => s + q * products.find((p) => p.sku === sku)!.price, 0) + 499;
    const c = await prisma.customer.create({
      data: {
        tenantId, name: `Kunde ${n}`, company, vatId: vat, email: `kunde${n}@mail.test`,
        billingAddress: { line1: "Hauptstr. 1", postalCode: zip, city, country },
      },
    });
    const o = await prisma.order.create({
      data: {
        tenantId, channelId: channel.id, externalId: String(1000 + n), orderNumber: `SHO-${1000 + n}`, customerId: c.id,
        shippingCents: 499, totalCents: total, paymentStatus: "PAID", placedAt: new Date(Date.now() - n * 3600_000 * 5),
        shippingAddress: { name: `Kunde ${n}`, line1: "Hauptstr. 1", postalCode: zip, city, country },
        items: {
          create: items.map(([sku, q, rate]) => ({
            productId: pid[sku], sku, name: products.find((p) => p.sku === sku)!.name, quantity: q,
            unitPriceCents: products.find((p) => p.sku === sku)!.price, taxRateBp: rate,
          })),
        },
      },
    });
    for (const [sku, q] of items) {
      await prisma.stockLevel.updateMany({ where: { productId: pid[sku]!, warehouseId: wh.id }, data: { reserved: { increment: q } } });
    }
    return o;
  };

  await mk(1, "DE", "Köln", "50667", null, null, [["TASSE-01", 2, 1900]]); // B2C Inland → düz PDF
  await mk(2, "DE", "München", "80331", "Muster AG", "DE987654321", [["TELLER-02", 4, 1900], ["BUCH-03", 1, 700]]); // B2B Inland, karışık oran → E-Rechnung
  await mk(3, "FR", "Lyon", "69001", "Société SARL", "FR12345678901", [["TASSE-01", 6, 1900]]); // AB içi B2B (VIES gerekir)
  await mk(4, "CH", "Zürich", "8001", null, null, [["TELLER-02", 2, 1900]]); // AB dışı → gümrük
  await mk(5, "AT", "Wien", "1010", null, null, [["BUCH-03", 8, 700]]); // OSS, stok açığı (5 var, 8 sipariş)

  console.log("Seed tamam. Giriş: /dev-login (Inhaber) veya /dev-login?as=dev-steuerberater");
}

main().finally(() => prisma.$disconnect());

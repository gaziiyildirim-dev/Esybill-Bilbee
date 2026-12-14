import { AppError } from "../core/errors";
import { prismaBase } from "../core/tenant-db";
import { decryptJson } from "../core/crypto";
import type { Storage } from "../core/storage";
import { shipReserved } from "../stock/stock-service";
import { DhlAdapter, type DhlCredentials } from "./dhl/adapter";
import { GlsAdapter, type GlsCredentials } from "./gls/adapter";
import { DpdAdapter, type DpdCredentials } from "./dpd/adapter";
import { needsCustoms, type CarrierAdapter } from "./types";
import type { Address } from "../channels/types";

function adapterFor(carrier: string, creds: unknown): CarrierAdapter {
  if (carrier === "DHL") return new DhlAdapter(creds as DhlCredentials);
  if (carrier === "GLS") return new GlsAdapter(creds as GlsCredentials);
  if (carrier === "DPD") return new DpdAdapter(creds as DpdCredentials);
  throw new AppError("carrier_unsupported", { carrier }); // Hermes sonraki adım
}

/**
 * Tek tıkla etiket: DHL etiketi (+AB dışı gümrük belgesi) → depola → Shipment kaydı → stok düş → SHIPPED.
 * Etiket başarısızsa hiçbir stok/durum değişmez (önce dış çağrı, sonra transaction).
 */
export async function createLabel(args: { tenantId: string; orderId: string; carrierAccountId: string; storage: Storage }) {
  const { tenantId, orderId, storage } = args;

  const order = await prismaBase.order.findFirst({
    where: { id: orderId, tenantId },
    include: { items: { include: { product: true } } },
  });
  if (!order) throw new AppError("not_found");
  if (order.status === "SHIPPED" || order.status === "DELIVERED") throw new AppError("order_shipped");

  const acct = await prismaBase.carrierAccount.findFirst({ where: { id: args.carrierAccountId, tenantId, active: true } });
  if (!acct?.encryptedCredentials) throw new AppError("carrier_missing");

  const to = order.shippingAddress as unknown as Address & { name?: string };
  const customer = order.customerId ? await prismaBase.customer.findFirst({ where: { id: order.customerId, tenantId } }) : null;

  const weight = order.items.reduce((s, i) => s + (i.product?.weightGrams ?? 500) * i.quantity, 0);
  const customsItems = needsCustoms(to.country)
    ? order.items.map((i) => {
        if (!i.product?.hsCode || !i.product.originCountry)
          throw new AppError("customs_missing", { sku: i.sku });
        return {
          description: i.name,
          hsCode: i.product.hsCode,
          originCountry: i.product.originCountry,
          quantity: i.quantity,
          valueCents: i.unitPriceCents * i.quantity,
        };
      })
    : undefined;

  const carrier = adapterFor(acct.carrier, decryptJson(acct.encryptedCredentials));
  const result = await carrier.createShipment({
    orderRef: order.orderNumber,
    to: { ...to, name: to.name ?? customer?.name ?? "Unbekannt" },
    weightGrams: weight,
    customsItems,
  });

  const labelKey = `${tenantId}/labels/${order.id}-${result.trackingNumber}.pdf`;
  await storage.put(labelKey, result.labelPdf, "application/pdf");
  let customsKey: string | undefined;
  if (result.customsDocPdf) {
    customsKey = `${tenantId}/customs/${order.id}-${result.trackingNumber}.pdf`;
    await storage.put(customsKey, result.customsDocPdf, "application/pdf");
  }

  const warehouse = await prismaBase.warehouse.findFirst({ where: { tenantId, isDefault: true } });
  return prismaBase.$transaction(async (tx) => {
    const shipment = await tx.shipment.create({
      data: {
        tenantId, orderId: order.id, carrierAccountId: acct.id, status: "LABEL_PRINTED",
        trackingNumber: result.trackingNumber, labelStorageKey: labelKey, customsDocKey: customsKey,
        weightGrams: weight, costCents: result.costCents,
      },
    });
    const skus: string[] = [];
    for (const i of order.items) {
      if (!i.productId || !warehouse) continue;
      await shipReserved(tx, { tenantId, productId: i.productId, warehouseId: warehouse.id, quantity: i.quantity, orderId: order.id });
      skus.push(i.sku);
    }
    await tx.order.updateMany({ where: { id: order.id, tenantId }, data: { status: "SHIPPED" } });
    return { shipmentId: shipment.id, trackingNumber: result.trackingNumber, affectedSkus: skus };
  });
}

const TRACK_URL: Record<string, (n: string) => string> = {
  DHL: (n) => `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${encodeURIComponent(n)}`,
  DPD: (n) => `https://tracking.dpd.de/status/de_DE/parcel/${encodeURIComponent(n)}`,
  GLS: (n) => `https://gls-group.com/DE/de/paketverfolgung?match=${encodeURIComponent(n)}`,
  HERMES: (n) => `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation/#${encodeURIComponent(n)}`,
  DP: (n) => `https://www.deutschepost.de/sendung/simpleQuery.html?form.sendungsnummer=${encodeURIComponent(n)}`,
};
export const trackingUrl = (carrier: string, no: string) => TRACK_URL[carrier]?.(no) ?? null;

/**
 * Manuelle Sendung: funktioniert mit JEDEM Versanddienst (DPD, GLS, Hermes, Deutsche Post …), ohne API-Anbindung.
 * Etikett wird im Portal des Dienstes erstellt; hier werden Sendungsnummer (+ optional das Etikett-PDF) erfasst, Lager gebucht, Status gesetzt.
 */
export async function markShippedManually(args: {
  tenantId: string; orderId: string; carrier: "DHL" | "DPD" | "HERMES" | "GLS" | "DP" | "OTHER"; trackingNumber: string; labelPdf?: Uint8Array; storage: Storage;
}) {
  const { tenantId, orderId } = args;
  const tracking = args.trackingNumber.trim();
  if (!/^[A-Za-z0-9\-_ ]{4,40}$/.test(tracking)) throw new AppError("tracking_invalid");
  const order = await prismaBase.order.findFirst({ where: { id: orderId, tenantId }, include: { items: true } });
  if (!order) throw new AppError("not_found");
  if (order.status === "SHIPPED" || order.status === "DELIVERED") throw new AppError("order_shipped");

  let acct = await prismaBase.carrierAccount.findFirst({ where: { tenantId, carrier: args.carrier, active: true } });
  if (!acct) acct = await prismaBase.carrierAccount.create({ data: { tenantId, carrier: args.carrier, name: `${args.carrier} (manuell)` } });

  let labelKey: string | undefined;
  if (args.labelPdf) {
    if (Buffer.from(args.labelPdf.slice(0, 5)).toString() !== "%PDF-") throw new AppError("label_not_pdf");
    labelKey = `${tenantId}/labels/${order.id}-${tracking}.pdf`;
    await args.storage.put(labelKey, args.labelPdf, "application/pdf");
  }
  const warehouse = await prismaBase.warehouse.findFirst({ where: { tenantId, isDefault: true } });
  return prismaBase.$transaction(async (tx) => {
    const shipment = await tx.shipment.create({
      data: { tenantId, orderId: order.id, carrierAccountId: acct!.id, status: "LABEL_PRINTED", trackingNumber: tracking, labelStorageKey: labelKey ?? null },
    });
    const skus: string[] = [];
    for (const i of order.items) {
      if (!i.productId || !warehouse) continue;
      await shipReserved(tx, { tenantId, productId: i.productId, warehouseId: warehouse.id, quantity: i.quantity, orderId: order.id });
      skus.push(i.sku);
    }
    await tx.order.updateMany({ where: { id: order.id, tenantId }, data: { status: "SHIPPED" } });
    return { shipmentId: shipment.id, trackingNumber: tracking, affectedSkus: skus };
  });
}

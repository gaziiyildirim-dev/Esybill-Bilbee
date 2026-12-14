import { AppError } from "../../core/errors";
import type { CarrierAdapter, ShipmentRequest, ShipmentResult } from "../types";
import { needsCustoms } from "../types";
import { toAlpha3 } from "./countries";

export interface DhlCredentials {
  username: string; // GKP kullanıcı
  password: string;
  apiKey: string; // developer.dhl.com
  billingNumber: string; // EKP + prosedür + katılım (14 hane)
  sandbox?: boolean;
  shipper: { name: string; line1: string; postalCode: string; city: string; country: string; email?: string };
}

const BASE = {
  sandbox: "https://api-sandbox.dhl.com/parcel/de/shipping/v2",
  prod: "https://api-eu.dhl.com/parcel/de/shipping/v2",
};

/**
 * Parcel DE Shipping API v2 gövdesi (saf fonksiyon → test edilebilir).
 * TODO(sor): V01PAK / V53WPAK ürün kodları ve customs alanlarını sandbox'ta doğrula.
 */
export function buildDhlBody(req: ShipmentRequest, c: DhlCredentials, today = new Date()) {
  const intl = needsCustoms(req.to.country) || req.to.country !== c.shipper.country;
  const shipment: Record<string, unknown> = {
    product: intl ? "V53WPAK" : "V01PAK",
    billingNumber: c.billingNumber,
    refNo: req.orderRef.slice(0, 35),
    shipDate: today.toISOString().slice(0, 10),
    shipper: {
      name1: c.shipper.name,
      addressStreet: c.shipper.line1,
      postalCode: c.shipper.postalCode,
      city: c.shipper.city,
      country: toAlpha3(c.shipper.country),
    },
    consignee: {
      name1: req.to.name,
      addressStreet: [req.to.line1, req.to.line2].filter(Boolean).join(" "),
      postalCode: req.to.postalCode,
      city: req.to.city,
      country: toAlpha3(req.to.country),
    },
    details: { weight: { uom: "g", value: Math.max(req.weightGrams, 1) } },
  };

  if (needsCustoms(req.to.country)) {
    if (!req.customsItems?.length) throw new AppError("customs_items");
    shipment.customs = {
      exportType: "COMMERCIAL_GOODS",
      items: req.customsItems.map((i) => ({
        itemDescription: i.description.slice(0, 50),
        countryOfOrigin: toAlpha3(i.originCountry),
        hsCode: i.hsCode,
        packagedQuantity: i.quantity,
        itemValue: { currency: "EUR", value: i.valueCents / 100 },
        itemWeight: { uom: "g", value: 1 }, // TODO(sor): kalem başına gerçek ağırlık
      })),
    };
  }
  return { profile: "STANDARD_GRUPPENVERSAND", shipments: [shipment] };
}

export class DhlAdapter implements CarrierAdapter {
  constructor(private readonly c: DhlCredentials, private readonly fetchImpl: typeof fetch = fetch) {}

  async createShipment(req: ShipmentRequest): Promise<ShipmentResult> {
    const base = this.c.sandbox ? BASE.sandbox : BASE.prod;
    const res = await this.fetchImpl(`${base}/orders?includeDocs=include&docFormat=PDF&validate=false`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "dhl-api-key": this.c.apiKey,
        authorization: "Basic " + Buffer.from(`${this.c.username}:${this.c.password}`).toString("base64"),
      },
      body: JSON.stringify(buildDhlBody(req, this.c)),
    });

    const json = (await res.json()) as any;
    const item = json?.items?.[0];
    if (!res.ok || !item?.shipmentNo || !item?.label?.b64) {
      const msg = item?.validationMessages?.map((m: any) => m.validationMessage).join("; ") ?? json?.detail ?? res.statusText;
      throw new AppError("dhl", { status: res.status, msg });
    }
    return {
      trackingNumber: item.shipmentNo,
      labelPdf: Buffer.from(item.label.b64, "base64"),
      customsDocPdf: item.customsDoc?.b64 ? Buffer.from(item.customsDoc.b64, "base64") : undefined,
    };
  }
}

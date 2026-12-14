import { AppError } from "../../core/errors";
import type { CarrierAdapter, ShipmentRequest, ShipmentResult } from "../types";
import { needsCustoms } from "../types";

export interface GlsCredentials {
  username: string;
  password: string;
  /** GLS-Ansprechpartner liefert die URL (z. B. https://shipit-wbm-xx01.gls-group.eu:8443/backend). */
  endpoint: string;
  contactId: string; // Shipper.ContactID
}

/** SSRF-Schutz: Endpoint nur https und nur gls-group.eu-Hosts. */
export function assertGlsEndpoint(endpoint: string): URL {
  let u: URL;
  try { u = new URL(endpoint); } catch { throw new AppError("carrier_endpoint"); }
  if (u.protocol !== "https:" || !/(^|\.)gls-group\.eu$/i.test(u.hostname) || u.username || u.password) throw new AppError("carrier_endpoint");
  return u;
}

const clip = (s: string, n: number) => s.slice(0, n);

/** ShipIT REST createParcels gövdesi (saf fonksiyon). TODO(sor): Alan adları/ürün kodu GLS sandbox'ında doğrulanmadı. */
export function buildGlsBody(req: ShipmentRequest, c: GlsCredentials, today = new Date()) {
  if (needsCustoms(req.to.country)) throw new AppError("carrier_customs", { carrier: "GLS" });
  return {
    Shipment: {
      ShipmentReference: [clip(req.orderRef, 40)],
      ShippingDate: today.toISOString().slice(0, 10),
      Product: "PARCEL",
      Consignee: {
        Address: {
          Name1: clip(req.to.name, 40),
          CountryCode: req.to.country.toUpperCase(),
          ZIPCode: clip(req.to.postalCode, 10),
          City: clip(req.to.city, 40),
          Street: clip([req.to.line1, req.to.line2].filter(Boolean).join(" "), 40),
        },
      },
      Shipper: { ContactID: c.contactId },
      ShipmentUnit: [{ Weight: Math.max(0.1, Math.round(req.weightGrams / 100) / 10) }],
    },
    PrintingOptions: { ReturnLabels: { TemplateSet: "NONE", LabelFormat: "PDF" } },
  };
}

export class GlsAdapter implements CarrierAdapter {
  constructor(private readonly c: GlsCredentials, private readonly fetchImpl: typeof fetch = fetch) {}
  async createShipment(req: ShipmentRequest): Promise<ShipmentResult> {
    const base = assertGlsEndpoint(this.c.endpoint).toString().replace(/\/+$/, "");
    const res = await this.fetchImpl(`${base}/rs/shipments`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/glsVersion1+json",
        accept: "application/glsVersion1+json, application/json",
        authorization: "Basic " + Buffer.from(`${this.c.username}:${this.c.password}`).toString("base64"),
      },
      body: JSON.stringify(buildGlsBody(req, this.c)),
    });
    let json: any = null;
    try { json = await res.json(); } catch { /* gövde yok */ }
    const created = json?.CreatedShipment;
    const parcel = created?.ParcelData?.[0];
    const label = created?.PrintData?.[0]?.Data;
    const tracking = parcel?.ParcelNumber ?? parcel?.TrackID;
    if (!res.ok || !tracking || !label) {
      const msg = json?.message ?? json?.title ?? json?.detail ?? res.statusText;
      throw new AppError("gls", { status: res.status, msg: String(msg).slice(0, 200) });
    }
    return { trackingNumber: String(tracking), labelPdf: Buffer.from(label, "base64") };
  }
}

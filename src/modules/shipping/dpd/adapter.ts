import { AppError } from "../../core/errors";
import type { CarrierAdapter, ShipmentRequest, ShipmentResult } from "../types";
import { needsCustoms } from "../types";

export interface DpdCredentials {
  delisId: string;
  password: string;
  depot: string; // sendingDepot, z. B. "0176"
  sandbox?: boolean;
  shipper: { name: string; line1: string; postalCode: string; city: string; country: string };
}

const HOST = { prod: "https://public-ws.dpd.com", stage: "https://public-ws-stage.dpd.com" };
const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const clip = (s: string, n: number) => esc(s.slice(0, n));
const tag = (xml: string, name: string) => new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml)?.[1];

export const dpdLoginXml = (c: DpdCredentials) =>
  `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns="http://dpd.com/common/service/types/LoginService/2.0"><soapenv:Header/><soapenv:Body><ns:getAuth><delisId>${esc(c.delisId)}</delisId><password>${esc(c.password)}</password><messageLanguage>de_DE</messageLanguage></ns:getAuth></soapenv:Body></soapenv:Envelope>`;

const party = (n: string, a: { name: string; line1: string; postalCode: string; city: string; country: string }) =>
  `<${n}><name1>${clip(a.name, 35)}</name1><street>${clip(a.line1, 35)}</street><country>${esc(a.country.toUpperCase())}</country><zipCode>${clip(a.postalCode, 9)}</zipCode><city>${clip(a.city, 35)}</city></${n}>`;

/** ShipmentService storeOrders (SOAP). Ağırlık DPD'de dekagram (10 g) birimidir. TODO(sor): DPD sandbox'ında doğrulanmadı. */
export function dpdStoreOrdersXml(req: ShipmentRequest, c: DpdCredentials, authToken: string) {
  if (needsCustoms(req.to.country)) throw new AppError("carrier_customs", { carrier: "DPD" });
  const dag = Math.max(1, Math.round(req.weightGrams / 10));
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns="http://dpd.com/common/service/types/Authentication/2.0" xmlns:ns1="http://dpd.com/common/service/types/ShipmentService/4.4"><soapenv:Header><ns:authentication><delisId>${esc(c.delisId)}</delisId><authToken>${esc(authToken)}</authToken><messageLanguage>de_DE</messageLanguage></ns:authentication></soapenv:Header><soapenv:Body><ns1:storeOrders><printOptions><printOption><outputFormat>PDF</outputFormat><paperFormat>A6</paperFormat></printOption></printOptions><order><generalShipmentData><identificationNumber>${clip(req.orderRef, 30)}</identificationNumber><sendingDepot>${esc(c.depot)}</sendingDepot><product>CL</product><mpsCompleteDelivery>0</mpsCompleteDelivery>${party("sender", c.shipper)}${party("recipient", { ...req.to, line1: [req.to.line1, req.to.line2].filter(Boolean).join(" ") })}</generalShipmentData><parcels><weight>${dag}</weight></parcels><productAndServiceData><orderType>consignment</orderType></productAndServiceData></order></ns1:storeOrders></soapenv:Body></soapenv:Envelope>`;
}

export class DpdAdapter implements CarrierAdapter {
  constructor(private readonly c: DpdCredentials, private readonly fetchImpl: typeof fetch = fetch) {}
  private async soap(path: string, body: string): Promise<string> {
    const res = await this.fetchImpl(`${this.c.sandbox ? HOST.stage : HOST.prod}${path}`, { method: "POST", redirect: "error", headers: { "content-type": "text/xml; charset=utf-8", soapaction: '""' }, body });
    const text = await res.text();
    if (!res.ok) throw new AppError("dpd", { status: res.status, msg: (tag(text, "faultstring") ?? res.statusText).slice(0, 200) });
    return text;
  }
  async createShipment(req: ShipmentRequest): Promise<ShipmentResult> {
    const login = await this.soap("/services/LoginService/V2_0/", dpdLoginXml(this.c));
    const authToken = tag(login, "authToken");
    if (!authToken) throw new AppError("dpd", { status: 401, msg: "login" });
    const out = await this.soap("/services/ShipmentService/V4_4/", dpdStoreOrdersXml(req, this.c, authToken));
    const tracking = tag(out, "parcelLabelNumber"), pdf = tag(tag(out, "output") ?? "", "content");
    if (!tracking || !pdf) throw new AppError("dpd", { status: 200, msg: (tag(out, "errorMessage") ?? "no label").slice(0, 200) });
    return { trackingNumber: tracking.trim(), labelPdf: Buffer.from(pdf.trim(), "base64") };
  }
}

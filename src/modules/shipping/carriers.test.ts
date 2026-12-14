import { describe, expect, it } from "vitest";
import { GlsAdapter, assertGlsEndpoint, buildGlsBody, type GlsCredentials } from "./gls/adapter";
import { DpdAdapter, dpdStoreOrdersXml, type DpdCredentials } from "./dpd/adapter";
import type { ShipmentRequest } from "./types";

const req: ShipmentRequest = { orderRef: "S-1", to: { name: "Max <&> Muster", line1: "Weg 1", line2: "App 2", postalCode: "10115", city: "Berlin", country: "DE" }, weightGrams: 1250 };
const gls: GlsCredentials = { username: "u", password: "p", endpoint: "https://shipit-wbm-de01.gls-group.eu:8443/backend", contactId: "276a" };
const dpd: DpdCredentials = { delisId: "id", password: "pw", depot: "0176", shipper: { name: "ACME", line1: "Str 1", postalCode: "80331", city: "München", country: "DE" } };
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("GLS", () => {
  it("gövde: referans, kg, adres birleştirme; AB dışı reddedilir", () => {
    const b = buildGlsBody(req, gls, new Date("2026-03-10T12:00:00Z"));
    expect(b.Shipment).toMatchObject({ ShippingDate: "2026-03-10", Product: "PARCEL", Shipper: { ContactID: "276a" } });
    expect(b.Shipment.Consignee.Address).toMatchObject({ Street: "Weg 1 App 2", CountryCode: "DE" });
    expect(b.Shipment.ShipmentUnit[0]!.Weight).toBe(1.3);
    expect(() => buildGlsBody({ ...req, to: { ...req.to, country: "US" } }, gls)).toThrow();
  });
  it("endpoint SSRF koruması", () => {
    for (const e of ["http://x.gls-group.eu", "https://evil.example.com", "https://gls-group.eu.evil.com", "https://u:p@a.gls-group.eu", "not a url", "https://127.0.0.1"]) expect(() => assertGlsEndpoint(e)).toThrow();
    expect(() => assertGlsEndpoint(gls.endpoint)).not.toThrow();
  });
  it("başarılı yanıt: takip + PDF; yetki/başlık/URL; hata yanıtı AppError", async () => {
    let seen: any;
    const ok = new GlsAdapter(gls, (async (u: string, i: any) => { seen = { u, i }; return new Response(JSON.stringify({ CreatedShipment: { ParcelData: [{ TrackID: "T1", ParcelNumber: "59123" }], PrintData: [{ Data: b64("%PDF-x") }] } }), { status: 200 }); }) as never);
    const r = await ok.createShipment(req);
    expect(r.trackingNumber).toBe("59123"); expect(Buffer.from(r.labelPdf).toString()).toBe("%PDF-x");
    expect(seen.u).toBe("https://shipit-wbm-de01.gls-group.eu:8443/backend/rs/shipments");
    expect(seen.i.headers.authorization).toBe("Basic " + b64("u:p")); expect(seen.i.redirect).toBe("error");
    const bad = new GlsAdapter(gls, (async () => new Response(JSON.stringify({ message: "ungültig" }), { status: 400 })) as never);
    await expect(bad.createShipment(req)).rejects.toMatchObject({ code: "gls" });
  });
});

describe("DPD", () => {
  it("XML: kaçışlı alanlar, dekagram ağırlık, token; AB dışı reddedilir", () => {
    const x = dpdStoreOrdersXml(req, dpd, "TOK");
    expect(x).toContain("<authToken>TOK</authToken>"); expect(x).toContain("Max &lt;&amp;&gt; Muster");
    expect(x).toContain("<weight>125</weight>"); expect(x).toContain("<street>Weg 1 App 2</street>");
    expect(() => dpdStoreOrdersXml({ ...req, to: { ...req.to, country: "CN" } }, dpd, "t")).toThrow();
  });
  it("akış: önce login sonra storeOrders; etiket çözülür; sandbox host; login/hata yanıtları", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(u); return new Response(u.includes("Login") ? "<x><authToken>TOK</authToken></x>" : `<r><parcelLabelNumber>09981234</parcelLabelNumber><output><content>${b64("%PDF-d")}</content></output></r>`, { status: 200 }); }) as never;
    const r = await new DpdAdapter({ ...dpd, sandbox: true }, f).createShipment(req);
    expect(r.trackingNumber).toBe("09981234"); expect(Buffer.from(r.labelPdf).toString()).toBe("%PDF-d");
    expect(urls[0]).toBe("https://public-ws-stage.dpd.com/services/LoginService/V2_0/"); expect(urls[1]).toContain("ShipmentService");
    const noTok = new DpdAdapter(dpd, (async () => new Response("<x/>", { status: 200 })) as never);
    await expect(noTok.createShipment(req)).rejects.toMatchObject({ code: "dpd" });
    const fault = new DpdAdapter(dpd, (async () => new Response("<f><faultstring>denied</faultstring></f>", { status: 500 })) as never);
    await expect(fault.createShipment(req)).rejects.toMatchObject({ code: "dpd" });
  });
});

import { describe, expect, it } from "vitest";
import { shipmentsCsv } from "./csv-export";
import { trackingUrl } from "./shipment-service";

describe("kargo CSV", () => {
  it("BOM, ayraç, tırnak ve formül enjeksiyonu", () => {
    const csv = shipmentsCsv([{ orderNumber: "S-1", name: '=HYPERLINK("x")', line1: "Weg; 1", postalCode: "10115", city: "Berlin", country: "DE", weightGrams: 1250 }]);
    expect(csv.startsWith("﻿Referenz;")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain('"Weg; 1"');
    expect(csv).toContain(";1.25");
  });
  it("takip bağlantıları", () => {
    expect(trackingUrl("DPD", "01234567890123")).toContain("dpd.de");
    expect(trackingUrl("OTHER", "x")).toBeNull();
  });
});

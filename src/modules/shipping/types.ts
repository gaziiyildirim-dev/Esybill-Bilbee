import type { Address } from "../channels/types";

export interface ShipmentRequest {
  orderRef: string;
  to: Address & { name: string };
  weightGrams: number;
  customsItems?: { description: string; hsCode: string; originCountry: string; quantity: number; valueCents: number }[];
}

export interface ShipmentResult {
  trackingNumber: string;
  labelPdf: Uint8Array;
  customsDocPdf?: Uint8Array; // AB dışı: CN22/CN23
  costCents?: number;
}

export interface CarrierAdapter {
  createShipment(req: ShipmentRequest): Promise<ShipmentResult>;
}

const EU = ["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"];
export const needsCustoms = (country: string) => !EU.includes(country);

/** Çekirdek yalnızca bu tipi görür; Shopify/Amazon JSON'u adaptörde dönüştürülür. */
export interface UnifiedOrder {
  channelType: "SHOPIFY" | "AMAZON" | "WOOCOMMERCE" | "EBAY" | "SHOPWARE" | "KAUFLAND" | "OTTO" | "ETSY" | "MANUAL";
  externalId: string;
  placedAt: Date;
  currency: string;
  customer: { name: string; email?: string; company?: string; vatId?: string };
  billingAddress: Address;
  shippingAddress: Address;
  items: { sku: string; name: string; quantity: number; unitGrossCents: number; taxRateBp: number }[];
  shippingCents: number;
  totalCents: number;
  paid: boolean;
}

export interface Address {
  line1: string; line2?: string; city: string; postalCode: string; country: string; // ISO-2
}

export interface ChannelAdapter {
  fetchOrdersSince(since: Date): Promise<UnifiedOrder[]>;
  pushStock(sku: string, available: number): Promise<void>;
  markShipped(externalId: string, trackingNumber: string, carrier: string): Promise<void>;
}

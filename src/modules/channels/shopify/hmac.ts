import { createHmac, timingSafeEqual } from "node:crypto";

/** Shopify: X-Shopify-Hmac-Sha256 = base64(HMAC-SHA256(rawBody, appSecret)). */
export function verifyShopifyHmac(rawBody: string, headerHmac: string | null, secret: string): boolean {
  if (!headerHmac || !secret) return false;
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const given = Buffer.from(headerHmac, "base64");
  return given.length === digest.length && timingSafeEqual(given, digest);
}

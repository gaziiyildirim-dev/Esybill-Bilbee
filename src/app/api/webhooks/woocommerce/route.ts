import { prismaBase } from "@/modules/core/tenant-db";
import { decryptJson } from "@/modules/core/crypto";
import { verifyShopifyHmac as verifyHmac } from "@/modules/channels/shopify/hmac";
import { shopifyOrderQueue } from "@/workers/queues";

export const runtime = "nodejs";

/** WooCommerce: Webhook-Thema "Order created". Geheimnis pro Shop (verschlüsselt im Channel). Idempotent über X-WC-Webhook-ID + Ressource. */
export async function POST(req: Request) {
  const raw = await req.text();
  const source = req.headers.get("x-wc-webhook-source");
  const topic = req.headers.get("x-wc-webhook-topic");
  const hookId = req.headers.get("x-wc-webhook-id");
  const sig = req.headers.get("x-wc-webhook-signature");
  if (!source) return new Response("ping", { status: 200 }); // WooCommerce sendet beim Anlegen einen Ping ohne Header
  if (!topic || !hookId) return new Response("eksik başlık", { status: 400 });

  let host: string;
  try { host = new URL(source).host.toLowerCase(); } catch { return new Response("kaynak geçersiz", { status: 400 }); }
  const channel = await prismaBase.channel.findFirst({ where: { type: "WOOCOMMERCE", externalShopId: host, active: true } });
  if (!channel?.encryptedCredentials) return new Response("kanal yok", { status: 200 });
  const secret = decryptJson<{ webhookSecret?: string }>(channel.encryptedCredentials).webhookSecret ?? "";
  if (!verifyHmac(raw, sig, secret)) return new Response("imza geçersiz", { status: 401 });
  if (topic !== "order.created") return new Response("ilgisiz konu", { status: 200 });

  let payload: { id?: number | string };
  try { payload = JSON.parse(raw); } catch { return new Response("json", { status: 400 }); }
  try {
    const ev = await prismaBase.webhookEvent.create({ data: { tenantId: channel.tenantId, source: "woocommerce", externalId: `${host}:${payload.id}`, payload: payload as object } });
    await shopifyOrderQueue.add("order", { tenantId: channel.tenantId, channelId: channel.id, webhookEventId: ev.id });
  } catch {
    return new Response("zaten alındı", { status: 200 });
  }
  return new Response("ok", { status: 200 });
}

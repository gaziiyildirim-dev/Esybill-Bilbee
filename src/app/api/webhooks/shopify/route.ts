import { prismaBase } from "@/modules/core/tenant-db";
import { verifyShopifyHmac } from "@/modules/channels/shopify/hmac";
import { shopifyOrderQueue } from "@/workers/queues";

export const runtime = "nodejs";

/** Hızlı yanıt: doğrula → kaydet (idempotent) → kuyruğa at → 200. İş mantığı worker'da. */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyShopifyHmac(raw, req.headers.get("x-shopify-hmac-sha256"), process.env.SHOPIFY_API_SECRET ?? "")) {
    return new Response("imza geçersiz", { status: 401 });
  }

  const topic = req.headers.get("x-shopify-topic");
  const shop = req.headers.get("x-shopify-shop-domain");
  const webhookId = req.headers.get("x-shopify-webhook-id");
  if (!topic || !shop || !webhookId) return new Response("eksik başlık", { status: 400 });
  if (topic !== "orders/create") return new Response("ilgisiz konu", { status: 200 });
  // TODO(sor): orders/cancelled, orders/paid, refunds/create + zorunlu GDPR webhook'ları (customers/redact vb.)

  const channel = await prismaBase.channel.findFirst({
    where: { type: "SHOPIFY", externalShopId: shop, active: true },
  });
  if (!channel) return new Response("kanal yok", { status: 200 }); // 200: Shopify tekrar denemesin

  let ev;
  try {
    ev = await prismaBase.webhookEvent.create({
      data: { tenantId: channel.tenantId, source: "shopify", externalId: webhookId, payload: JSON.parse(raw) },
    });
  } catch {
    return new Response("zaten alındı", { status: 200 }); // idempotency (kural 7)
  }

  await shopifyOrderQueue.add("order", { tenantId: channel.tenantId, channelId: channel.id, webhookEventId: ev.id });
  return new Response("ok", { status: 200 });
}

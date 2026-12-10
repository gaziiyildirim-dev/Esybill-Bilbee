import Stripe from "stripe";
import { prismaBase } from "@/modules/core/tenant-db";
import { planFromPriceId } from "@/modules/billing/plans";

export const runtime = "nodejs";

let client: Stripe | undefined;
/** Tembel: anahtar yokken import/derleme patlamasın. */
const stripe = () => (client ??= new Stripe(process.env.STRIPE_SECRET_KEY ?? ""));

export async function POST(req: Request) {
  const body = await req.text(); // ham gövde imza doğrulaması için şart
  const sig = req.headers.get("stripe-signature");
  if (!sig) return new Response("imza yok", { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET ?? "");
  } catch {
    return new Response("imza geçersiz", { status: 400 });
  }

  // Idempotency (CLAUDE.md kural 7): aynı olay ikinci kez gelirse no-op.
  try {
    await prismaBase.webhookEvent.create({
      data: { source: "stripe", externalId: event.id, payload: event as unknown as object },
    });
  } catch {
    return new Response("zaten işlendi", { status: 200 });
  }

  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const sub = event.data.object as Stripe.Subscription;
    const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
    const priceId = sub.items.data[0]?.price.id;
    const plan = event.type === "customer.subscription.deleted" ? "FREE" : priceId ? planFromPriceId(priceId) : null;

    if (plan) {
      await prismaBase.tenant.updateMany({
        where: { stripeCustomerId: customerId },
        data: {
          plan,
          stripeSubscriptionId: sub.id,
          planStatus: sub.status === "past_due" ? "past_due" : sub.status === "canceled" ? "canceled" : "active",
          currentPeriodEnd: new Date(sub.current_period_end * 1000),
        },
      });
    }
  }

  await prismaBase.webhookEvent.updateMany({
    where: { source: "stripe", externalId: event.id },
    data: { processedAt: new Date() },
  });
  return new Response("ok", { status: 200 });
}

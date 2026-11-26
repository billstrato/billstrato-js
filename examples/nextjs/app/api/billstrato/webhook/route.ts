import { constructEvent, SignatureVerificationError } from "@billstrato/sdk/webhooks";

export async function POST(req: Request) {
  let event;
  try {
    // The raw body: never parse it before verifying.
    event = await constructEvent(await req.text(), req.headers.get("billstrato-signature"), process.env.BILLSTRATO_WEBHOOK_SECRET!);
  } catch (e) {
    if (e instanceof SignatureVerificationError) return new Response(e.message, { status: 400 });
    throw e;
  }

  // The same event can arrive twice: skip ids you have seen.
  if (await alreadyHandled(event.id)) return new Response("ok");

  switch (event.type) {
    case "customer.entitlements_changed":
      // The full list of what the customer owns now. Enough for most apps.
      await saveEntitlements(event.data.customer.app_user_id, event.data.active);
      break;
    case "subscription.payment_failed":
      await notifyPaymentFailed(event.data.customer.app_user_id, event.data.subscription.provider);
      break;
    case "subscription.duplicate":
      await flagForSupport(event.data.customer.app_user_id, event.data.hint);
      break;
    default:
      // Other events, including types newer than this SDK.
      break;
  }
  await markHandled(event.id);
  return new Response("ok");
}

declare function alreadyHandled(id: string): Promise<boolean>;
declare function markHandled(id: string): Promise<void>;
declare function saveEntitlements(userId: string, active: string[]): Promise<void>;
declare function notifyPaymentFailed(userId: string, provider: string): Promise<void>;
declare function flagForSupport(userId: string, hint: string): Promise<void>;

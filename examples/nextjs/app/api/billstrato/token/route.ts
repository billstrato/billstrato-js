import { billstrato, currentUserId } from "../../../../lib/billstrato";

/** The browser asks here for a short-lived customer token. */
export async function GET() {
  const userId = await currentUserId();
  await billstrato.customers.upsert(userId); // first visit: create the customer
  const { token } = await billstrato.customers.createSession(userId, { ttlMinutes: 60 });
  return new Response(token, { headers: { "Cache-Control": "no-store" } });
}

# Billstrato for JavaScript and TypeScript

[![ci](https://github.com/billstrato/billstrato-js/actions/workflows/ci.yml/badge.svg)](https://github.com/billstrato/billstrato-js/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@billstrato/sdk.svg)](https://www.npmjs.com/package/@billstrato/sdk)

One billing layer for Stripe, PayPal, Mollie, Klarna, the App Store and Google Play. Your code asks one question: *may this customer use `pro`?*

```bash
npm install @billstrato/sdk
```

- **Zero dependencies.** ESM and CommonJS, full types, tree-shakeable.
- **Runs everywhere fetch runs:** Node 18+, Bun, Deno, Cloudflare Workers, Vercel Edge, browsers.
- **Safe by default:** automatic retries with backoff for calls that are safe to repeat, idempotency keys, timeouts, typed errors, webhook verification with Web Crypto.

| Import | Where | Key |
|---|---|---|
| `@billstrato/sdk` | your server | secret key `sk_...` |
| `@billstrato/sdk/client` | browsers, hybrid apps | publishable key `pk_...` + customer token |
| `@billstrato/sdk/react` | React | uses the client |
| `@billstrato/sdk/webhooks` | your webhook route | endpoint secret |

One package with four entry points, so server, client and webhook code share one version and one set of types, while a browser bundle never contains server code.

## Server

```ts
import { Billstrato } from "@billstrato/sdk";

const billstrato = new Billstrato(process.env.BILLSTRATO_SECRET_KEY!);

// The one check your app needs
if (await billstrato.customers.hasEntitlement(user.id, "pro")) {
  // unlock
}

// Everything about a customer
const info = await billstrato.customers.info(user.id);
info.entitlements.pro?.expires_at;
info.credits.coins;

// A checkout: redirect the customer to the provider's own payment page
const checkout = await billstrato.checkout.create({
  appUserId: user.id,
  items: [{ price_uuid: "..." }],
  successUrl: "https://app.example/thanks",
  cancelUrl: "https://app.example/pricing",
});
redirect(checkout.url);

// Credits: each key counts once, a balance never drops below zero
await billstrato.customers.consumeCredits(user.id, "coins", 5, `render-${render.id}`);

// Free access and credits: one entitlement for January, a whole product, 100 coins a month that lapse
await billstrato.customers.grant(user.id, "pro", { startsAt: new Date("2027-01-01T00:00:00Z"), expiresAt: "2027-02-01T00:00:00Z" });
await billstrato.customers.createComp(user.id, { product: "pro_monthly" });
await billstrato.customers.createCreditGrant(user.id, "coins", 100, { interval: "month", expiresAfter: "period" });
const given = await billstrato.customers.grants(user.id); // grants, comps, credit grants, expiring credits

// One link where the customer manages the subscription at whoever bills them
const { url } = await billstrato.subscriptions.manageLink(user.id, { returnUrl: "https://app.example/account" });
```

Send your catalog on every deploy. It is declarative: unchanged prices keep their id, a changed amount becomes a new price, and existing subscribers keep what they signed up for.

```ts
await billstrato.catalog.entitlements.upsert({ identifier: "pro", display_name: "Pro" });
await billstrato.catalog.products.upsert({
  identifier: "pro_monthly",
  name: "Pro",
  kind: "subscription",
  entitlements: [{ identifier: "pro" }],
  prices: [{ currency: "EUR", amount_minor: 999, interval: "month", trial_days: 14 }],
});
// A top-up only Pro customers can buy. Everybody else gets 409 entitlement_required_to_buy at the checkout.
await billstrato.catalog.products.upsert({
  identifier: "coins_500",
  name: "500 coins",
  kind: "consumable",
  entitlements: [{ identifier: "coins", credits: 500 }],
  prices: [{ currency: "EUR", amount_minor: 499 }],
  requires_entitlement: "pro",
});
```

### All resources

| Resource | Methods |
|---|---|
| `customers` | `info`, `find`, `hasEntitlement`, `upsert`, `createSession`, `grant`, `revoke`, `grants`, `updateGrant`, `revokeGrant`, `createComp`, `updateComp`, `revokeComp`, `createCreditGrant`, `updateCreditGrant`, `revokeCreditGrant`, `addCredits`, `consumeCredits`, `adjustCredits`, `alias`, `export`, `erase`, `list`, `listAll`, `count` |
| `checkout` | `create` |
| `subscriptions` | `cancel`, `resume`, `pause`, `extend`, `change`, `manageLink`, `list`, `listAll` |
| `orders`, `transactions` | `list`, `listAll` |
| `refunds` | `create` |
| `catalog` | `products.upsert/archive/list`, `entitlements.upsert/delete/list`, `offerings.upsert/delete/list`, `discounts.upsert/archive/list`, `discounts.storeOffers.upsert/remove/list/requestCodes/importCodes`, `setMapping`, `retrySync`, `previewImport`, `import` |
| `endpoints` | `upsert`, `rotate`, `delete`, `test`, `list` |
| `events` | `types`, `replay`, `reprocess`, `simulate`, `list`, `listAll`, `inbound` |
| `project`, `providers`, `analytics`, `referrals`, `legal` | context, setup status, provider capabilities, revenue, referral program and attribution, cancellation and withdrawal requests |

Anything newer than this SDK: `billstrato.request("GET", "/new/route", { query })`.

What a secret key cannot do on purpose: connect providers, create keys, manage the team, accept the data processing agreement. Those stay in the console.

### Lists

```ts
const page = await billstrato.customers.list({ search: "anna", limit: 50 });
for await (const sub of billstrato.subscriptions.listAll({ status: "past_due" })) {
  await remind(sub);
}
```

### Errors

Every failure throws a `BillstratoError` subclass. Branch on `code`, which never changes:

```ts
import { BillstratoError, PaymentRequiredError } from "@billstrato/sdk";

try {
  await billstrato.customers.consumeCredits(user.id, "coins", 5, `render-${id}`);
} catch (e) {
  if (e instanceof PaymentRequiredError && e.code === "insufficient_credits") return showTopUp();
  throw e;
}
```

| Class | Status | Typical codes |
|---|---|---|
| `InvalidRequestError` | 400 | `invalid_request` (see `fieldErrors`) |
| `AuthenticationError` | 401 | `invalid_authorization_header` |
| `PaymentRequiredError` | 402 | `insufficient_credits`, `billing_required` |
| `PermissionError` | 403 | `dpa_required`, preset too small |
| `NotFoundError` | 404 | `customer_not_found` |
| `ConflictError` | 409 | `already_subscribed`, `already_owned`, `entitlement_required_to_buy`, `active_store_subscription` |
| `RateLimitError` | 429 | retried for you; `retryAfter` |
| `ApiError` | 5xx | provider or Billstrato failure |
| `ConnectionError`, `TimeoutError` | 0 | network |

### Retries and idempotency

Reads, declarative upserts, keyed credit bookings and the like are retried up to twice (`maxRetries`) with exponential backoff and `Retry-After`. Calls that would do something twice when repeated (`subscriptions.extend`, `events.simulate`, `storeOffers.requestCodes`) are only retried when Billstrato answered 429 or 503, which means it did not process them. Checkouts, grants, comps, credit grants and refunds carry an `Idempotency-Key`; the SDK creates one per call and reuses it for its retries, or pass your own:

```ts
await billstrato.refunds.create(txId, { amountMinor: 500 }, { idempotencyKey: `refund-${ticket.id}` });
```

Options: `new Billstrato(key, { baseUrl, timeoutMs: 30_000, maxRetries: 2, fetch, appInfo: "my-app/1.4" })`. Every method also takes `{ timeoutMs, maxRetries, signal, idempotencyKey }` as its last argument.

## Webhooks

```ts
// app/api/billstrato/route.ts (Next.js)
import { constructEvent } from "@billstrato/sdk/webhooks";

export async function POST(req: Request) {
  const event = await constructEvent(await req.text(), req.headers.get("billstrato-signature"), process.env.BILLSTRATO_WEBHOOK_SECRET!);
  switch (event.type) {
    case "customer.entitlements_changed":
      await db.users.update(event.data.customer.app_user_id, { entitlements: event.data.active });
      break;
    case "subscription.payment_failed":
      await mail.paymentFailed(event.data.customer.app_user_id);
      break;
  }
  return new Response("ok");
}
```

- Pass the **raw body**, before any JSON parser. In Express use `express.raw({ type: "application/json" })`.
- The same event can arrive twice: remember `event.id`.
- During a secret rotation, pass both secrets: `constructEvent(body, header, [newSecret, oldSecret])`.
- If you listen to one event only, take `customer.entitlements_changed`: it carries the full list of what the customer owns.
- Testing your handler: `await sign(body, secret)` builds a valid header.

## Browser

Your server creates a short-lived customer token; the browser uses it with the publishable key.

```ts
// server
const { token } = await billstrato.customers.createSession(user.id);

// browser
import { BillstratoClient } from "@billstrato/sdk/client";

const billstrato = new BillstratoClient({
  publishableKey: "pk_live_...",
  customerToken: () => fetch("/api/billstrato-token").then((r) => r.text()), // fetched again when it expires
});

if (await billstrato.hasEntitlement("pro")) showPro();

const offering = await billstrato.getOffering(); // the default offering
await billstrato.startCheckout({ priceId: offering!.packages[0]!.price_id, successUrl: location.origin + "/thanks", cancelUrl: location.href });

// on /thanks: the provider's webhook may be a moment behind the redirect
await billstrato.waitForEntitlement("pro", { timeoutMs: 30_000 });

await billstrato.manageSubscription(); // opens the Stripe portal, PayPal, App Store, Play or Billstrato's page
```

Some products are only for customers who already have an entitlement (a credit top-up for Pro). `await billstrato.canBuy(pkg)` tells you before you show the button; offer the subscription when it is false.

No account yet? `await billstrato.signInAnonymously()` creates an anonymous customer and remembers it in localStorage; your server later moves it into the real account with `customers.alias(anonId, userId)`.

Promotion codes: `resolveDiscount(code, "web" | "ios" | "android")` says what to do, a checkout discount, an Apple offer code with its redeem link, or the Google Play offer to buy. Hybrid apps (Capacitor, React Native) send store purchases with `syncAppStoreTransaction(jws)` and `syncPlayPurchase(token, productId, kind)`.

## React

```tsx
import { BillstratoProvider, Entitlement, useEntitlement, useCredits } from "@billstrato/sdk/react";

<BillstratoProvider client={billstrato}>
  <Entitlement id="pro" fallback={<Paywall />}>
    <ProFeature />
  </Entitlement>
</BillstratoProvider>;

function Header() {
  const { active } = useEntitlement("pro");
  const { balance } = useCredits("coins");
  return <span>{active ? "Pro" : "Free"} · {balance} coins</span>;
}
```

The hooks refresh when the tab becomes visible again.

## Sandbox

`sk_test_` and `pk_test_` keys work on the sandbox: no real money, Playground scenarios, `billstrato.events.simulate("subscription_started", { appUserId })`.

## Development

```bash
npm install
npm test                    # unit tests, no network
npm run test:integration    # against a local API, see test/integration/api.test.ts
npm run build               # dist/esm, dist/cjs, dist/types
```

## Releasing

Releases are made by the Billstrato monorepo, which this repository mirrors: after each deploy of the API, an SDK that changed gets the next version (`package.json`, `src/version.ts` and `CHANGELOG.md` are updated in the release commit) and the tag `vX.Y.Z`. The `release` workflow checks that the tag matches the version, type-checks, tests, builds and publishes with provenance. A version that is on npm already is skipped.

One-time setup:

- Create the npm organization `billstrato` (the scope of `@billstrato/sdk`).
- Publish the first version by hand from the tag `v0.1.0`: `npm login`, `npm ci && npm run build && npm publish --access public`. npm allows trusted publishing only for a package that exists.
- On npmjs.com: *package → Settings → Trusted publisher → GitHub Actions*: organization `billstrato`, repository `billstrato-js`, workflow `release.yml`. From then on no token is stored anywhere.

## License

MIT

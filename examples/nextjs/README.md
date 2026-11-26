# Next.js example

The smallest complete setup: a paywall, a checkout, a success page that waits for access, and a webhook.

```
lib/billstrato.ts                    server client (secret key)
app/api/billstrato/token/route.ts    customer token for the browser
app/api/billstrato/webhook/route.ts  verified webhook
app/pricing/page.tsx                 paywall + checkout (client component)
app/thanks/page.tsx                  waits until "pro" is active
```

Environment:

```
BILLSTRATO_SECRET_KEY=sk_test_...
BILLSTRATO_WEBHOOK_SECRET=whsec_...
NEXT_PUBLIC_BILLSTRATO_PUBLISHABLE_KEY=pk_test_...
```

`currentUserId()` stands for your own authentication.

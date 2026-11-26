# Changelog

## 0.1.0 (2026-11-26)

First release.

- Server client `Billstrato` for every secret-key route: customers, credits, grants, checkout, subscriptions, refunds, catalog, store offers, endpoints, events, analytics, referrals, legal requests.
- Browser client `BillstratoClient` with cached customer info, change listeners, token refresh, anonymous customers, checkout redirect, manage link, promotion codes, store receipts.
- React bindings: `BillstratoProvider`, `useCustomer`, `useEntitlement`, `useCredits`, `<Entitlement>`.
- Webhooks: `constructEvent`, `verifySignature`, `sign`, typed events.
- Retries with backoff and Retry-After, idempotency keys, timeouts, typed errors.

Also in this release:
- Price migrations: move subscribers to another price with notice, `opt_in` consent for increases, and the customer's decision.
- Owner policy for product changes (`existing_owners`: apply_now, at_renewal, keep; `notify`; `remove_from_lifetime`) and the owner count of a product.
- Imports from RevenueCat (CSV and API), Stripe, App Store transaction ids, Google Play purchase tokens and CSV, with dry run and row report.
- Notification forwarding to a second URL, verifying one app of a store connection, sandbox reset, the revenue report and CSV/DATEV bookings export, the readiness check.
- Personal `cancel_url` / `withdraw_url` on manage links.
- Event types: subscription.action_required, subscription.trial_ending, subscription.price_change_*, product.entitlements_changed, customer.product_changed, refund.requested.


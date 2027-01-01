# Changelog

## 0.1.8 (2027-01-01)

- `eligibilityChecked` on `checkout.create()`: your server vouches that this customer may buy products with `requires_entitlement`, e.g. because it gave them the plan itself.

## 0.1.7 (2026-12-29)

- `ProjectContext.tax`: the VAT that checkouts and receipts carry (`behavior`, `rate_bps`, `reduced_rate_bps`, `automatic`, `note_de`, `note_en`).

## 0.1.6 (2026-12-29)

- Event type `subscription.price_change_reminder`: a week before an increase the customer has not answered. All price change events carry `customer`.

## 0.1.5 (2026-12-29)

- Maintenance release.

## 0.1.4 (2026-12-29)

- Maintenance release.

## 0.1.3 (2026-12-28)

- `ProjectContext.ai_clients_see_personal_data`: whether the workspace shows names, e-mail addresses and the like to its AI clients.

## 0.1.2 (2026-12-17)

- `credit_policy: "reset_plan"`: a refill takes back only what is left of the plan's own credits; top-ups the customer bought stay. `"reset"` still clears the whole balance.
- `analytics.paymentMethods()`, `analytics.topProducts()` and `analytics.topCustomers()`.
- Products for some customers only, e.g. credit top-ups for Pro: `requires_entitlement` on `ProductInput`, `ProductResult` and the paywall's `Package.product`; `BillstratoClient.canBuy(pkg)`. Anyone else gets `409 entitlement_required_to_buy` at the checkout.

## 0.1.1 (2026-12-10)

- `customers.erase()` answers a typed `EraseResult`: `renewals_stopped` and `still_renewing` name each subscription (`id`, `provider`).
- `receipt_url`, `invoice_url` and `invoice_pdf` on `Transaction` and `TransactionSnapshot`; `receipts` on `CustomerInfo` and `ClientCustomerInfo`; `Customer.billing_country` and `tax_id`; `Checkout.tax_minor` and `tax_behavior`.
- Error code `discount_value_fixed`: the API refuses an upsert that would change what a known promotion code is worth.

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
- Grant periods: `customers.grant(..., { startsAt, expiresAt })` (scheduled grants); the answer carries `starts_at` and `status`.
- `customers.grants()` lists grants, comps, credit grants and expiring credits; `updateGrant()` / `revokeGrant()` change or end one manual or referral grant.
- Comps (a product for free, credits refilled each period): `createComp()`, `updateComp()`, `revokeComp()`.
- Credit grants (credits once or every day, week, month or year; `add` or `top_up`; optional lapse): `createCreditGrant()`, `updateCreditGrant()`, `revokeCreditGrant()`.
- Credits that lapse: `adjustCredits` / `addCredits` take `expiresAt`; `CustomerInfo` gains `comps`, `credit_grants`, `expiring_credits` (also on the client view); ledger entries `expires_at`, `expired_at`, `grant_id`; grants `status`, `editable`, `comp_id`.
- Timestamps for these calls accept an ISO string or a `Date`.
- Event type `credits.expired` (`CreditsExpiredData` with `lot_id`); `credits.granted` from comps and credit grants carries `grant_id` and `expires_at`.
- `subscriptions.change(id, price, { effective: "period_end" })`: a plan change (downgrade) that waits for the end of the paid period; `pending_price_id`, `pending_change_at` on subscriptions.
- `DiscountInput.max_per_customer` and `first_purchase_only`; `ManageLink.change_url`.
- Event types `subscription.change_scheduled` and `subscription.change_canceled`.
- `skipped_reasons` on price migrations: subscriptions with a scheduled plan change are skipped (`change_scheduled`).
- `409 change_scheduled` from pause and extend while a plan change waits for the period end.

import type { CustomerRef, Environment, Order, Ownership, Provider, SubscriptionStatus, Timestamp } from "./types.js";

/** Every event type Billstrato sends. `GET /events/types` lists them with a description. */
export const EVENT_TYPES = [
  "customer.entitlements_changed",
  "customer.merged",
  "customer.purchase_transferred",
  "customer.purchase_shared",
  "customer.erased",
  "subscription.pending",
  "subscription.trial_started",
  "subscription.trial_converted",
  "subscription.activated",
  "subscription.renewed",
  "subscription.extended",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.grace_period_entered",
  "subscription.payment_failed",
  "subscription.billing_recovered",
  "subscription.paused",
  "subscription.resumed",
  "subscription.product_changed",
  "subscription.change_scheduled",
  "subscription.change_canceled",
  "subscription.replaced",
  "subscription.duplicate",
  "subscription.expired",
  "subscription.revoked",
  "subscription.reactivated",
  "subscription.action_required",
  "subscription.trial_ending",
  "subscription.price_change_scheduled",
  "subscription.price_change_reminder",
  "subscription.price_change_pending",
  "subscription.price_change_accepted",
  "subscription.price_change_declined",
  "subscription.price_change_applied",
  "product.entitlements_changed",
  "customer.product_changed",
  "refund.requested",
  "order.pending",
  "order.paid",
  "order.partially_refunded",
  "order.refunded",
  "order.disputed",
  "order.dispute_won",
  "order.duplicate",
  "order.failed",
  "order.canceled",
  "payment.pending",
  "payment.succeeded",
  "payment.failed",
  "refund.pending",
  "refund.succeeded",
  "refund.failed",
  "chargeback.succeeded",
  "chargeback_reversal.succeeded",
  "credits.granted",
  "credits.consumed",
  "credits.deducted",
  "credits.expired",
  "checkout.completed",
  "checkout.processing",
  "checkout.expired",
  "checkout.failed",
  "discount.redeemed",
  "referral.attributed",
  "referral.rewarded",
  "legal.cancellation_received",
  "legal.withdrawal_received",
  "catalog.sync_failed",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/** The subscription as it is in the event: the state after the change. */
export interface SubscriptionSnapshot {
  id: string;
  provider: Provider;
  external_id: string;
  status: SubscriptionStatus;
  ownership: Ownership;
  auto_renew: boolean;
  quantity: number;
  currency: string;
  amount_minor: number;
  product_id: string | null;
  price_id: string | null;
  external_product_id: string;
  started_at: Timestamp;
  current_period_start: Timestamp;
  current_period_end: Timestamp | null;
  trial_end: Timestamp | null;
  grace_until: Timestamp | null;
  resumes_at: Timestamp | null;
  canceled_at: Timestamp | null;
  ended_at: Timestamp | null;
  cancel_reason: string;
  pending_price_id?: string | null;
  pending_change_at?: Timestamp | null;
}

export interface TransactionSnapshot {
  id: string;
  provider: Provider;
  external_id: string;
  kind: "charge" | "refund" | "chargeback" | "chargeback_reversal";
  status: string;
  amount_minor: number;
  currency: string;
  payment_method: string;
  subscription_id: string | null;
  order_id: string | null;
  occurred_at: Timestamp;
  /** The provider's documents for the buyer; empty when it has none. */
  receipt_url?: string;
  invoice_url?: string;
  invoice_pdf?: string;
}

/** The payload per event family. Unknown future fields are kept, so cast with care rather than strip. */
export interface EventDataMap {
  "customer.entitlements_changed": { customer: CustomerRef; active: string[]; granted: string[]; revoked: string[] };
  "customer.merged": { from: CustomerRef; customer: CustomerRef };
  "customer.purchase_transferred": { from: CustomerRef; to: CustomerRef; source: "subscription" | "order"; source_id: string };
  "customer.purchase_shared": { from: CustomerRef; to: CustomerRef };
  "customer.erased": { customer: { id: string } };
  "subscription.replaced": { customer: CustomerRef; subscription: SubscriptionSnapshot; replaced_by: string };
  "subscription.duplicate": { customer: CustomerRef; subscription: SubscriptionSnapshot; existing: SubscriptionSnapshot; hint: string };
  "order.duplicate": { customer: CustomerRef; order: Order; product?: string; [key: string]: unknown };
  "credits.granted": CreditsData;
  "credits.consumed": CreditsData;
  "credits.deducted": CreditsData;
  "credits.expired": CreditsExpiredData;
  "checkout.completed": CheckoutData;
  "checkout.processing": CheckoutData;
  "checkout.expired": CheckoutData;
  "checkout.failed": CheckoutData;
  "discount.redeemed": { customer?: CustomerRef; discount: { code: string; store: string; kind: string; offer: string; personal_code: boolean } };
  "referral.attributed": { referrer: CustomerRef; referee: CustomerRef };
  "referral.rewarded": { referral: { id: string; referrer_id: string; referee_id: string; entitlement: string } };
  "legal.cancellation_received": LegalData;
  "legal.withdrawal_received": LegalData;
  "catalog.sync_failed": { price_id: string; provider: Provider; error: string };
  /** A renewal needs the customer to confirm the payment (3-D Secure): send them to hosted_invoice_url. */
  "subscription.action_required": { customer: CustomerRef; subscription?: SubscriptionSnapshot; invoice_id: string; hosted_invoice_url: string; amount_minor: number; currency: string };
  "subscription.trial_ending": { customer: CustomerRef; subscription?: SubscriptionSnapshot; trial_end: Timestamp | null };
  "subscription.price_change_scheduled": PriceChangeData & { mode: "notify" | "opt_in"; old_price: EventPrice; new_price: EventPrice; handled_by: "billstrato" | "store"; consent_url?: string };
  /** A week before an increase nobody answered: remind the customer. */
  "subscription.price_change_reminder": PriceChangeData & { mode: "opt_in"; old_price: EventPrice; new_price: EventPrice; handled_by: "billstrato"; consent_url: string };
  "subscription.price_change_pending": PriceChangeData;
  "subscription.price_change_accepted": PriceChangeData & { decided_by?: string };
  "subscription.price_change_declined": PriceChangeData & { decided_by?: string };
  "subscription.price_change_applied": PriceChangeData;
  "product.entitlements_changed": {
    product: { id: string; identifier: string };
    existing_owners: { policy: OwnersPolicy; subscribers: number; lifetime_buyers: number; added: string[]; removed: string[]; notify: boolean };
  };
  "customer.product_changed": { customer: CustomerRef; product: string; policy: OwnersPolicy; effective: string; added: string[]; removed: string[] };
  /** Apple asked for consumption data before deciding a refund. answered: Billstrato replied for you. */
  "refund.requested": {
    customer: CustomerRef;
    provider: Provider;
    transaction_id: string;
    product_id: string;
    reason: string;
    answered: boolean;
    delivery_status: string;
    consumption_percent?: number;
  };
}

export type OwnersPolicy = "apply_now" | "at_renewal" | "keep";

export interface EventPrice {
  id: string;
  amount_minor: number;
  currency: string;
}

export interface PriceChangeData {
  customer: CustomerRef;
  subscription: SubscriptionSnapshot;
  migration_id: string;
  effective_at: Timestamp;
}

export interface CreditsData {
  customer: CustomerRef;
  entitlement: string;
  delta: number;
  balance: number;
  /** "grant" when a comp or credit grant booked them. */
  reason: string;
  /** The comp or credit grant that booked them. */
  grant_id?: string;
  /** When these credits lapse. */
  expires_at?: Timestamp;
}

/** Credits that were not spent in time and lapsed. */
export interface CreditsExpiredData {
  customer: CustomerRef;
  entitlement: string;
  /** Negative: what lapsed. */
  delta: number;
  balance: number;
  reason: "expired";
  lot_id: string;
}

export interface CheckoutData {
  customer: CustomerRef;
  checkout: { id: string; provider: string; status: string; total_minor: number; currency: string; metadata: Record<string, unknown> };
}

export interface LegalData {
  legal_request: { id: string; reference: string; kind: "cancellation" | "withdrawal"; received_at: Timestamp; matched_subscription: string | null; order: string | null };
}

type SubscriptionEvents = Exclude<Extract<EventType, `subscription.${string}`>, "subscription.replaced" | "subscription.duplicate">;
type OrderEvents = Exclude<Extract<EventType, `order.${string}`>, "order.duplicate">;
type MoneyEvents = Extract<EventType, `payment.${string}` | `refund.${string}` | `chargeback${string}`>;

export type EventData<T extends EventType> = T extends keyof EventDataMap
  ? EventDataMap[T]
  : T extends SubscriptionEvents
    ? { customer: CustomerRef; subscription: SubscriptionSnapshot }
    : T extends OrderEvents
      ? { customer: CustomerRef; order: Order }
      : T extends MoneyEvents
        ? { customer: CustomerRef; transaction: TransactionSnapshot }
        : Record<string, unknown>;

interface EventBase<T extends string, D> {
  /** Stable id. The same event may arrive twice: remember it and skip repeats. */
  id: string;
  type: T;
  api_version: string;
  environment: Environment;
  project_id: string;
  created_at: Timestamp;
  data: D;
}

/** A verified webhook event. Narrow it with `switch (event.type)`. */
export type BillstratoEvent = { [T in EventType]: EventBase<T, EventData<T>> }[EventType];

/** An event of a type this SDK version does not know yet. */
export type UnknownEvent = EventBase<string, Record<string, unknown>>;

/** Timestamps are ISO 8601 strings, money is an integer in minor units (999 = 9.99). */
export type Timestamp = string;
export type Environment = "sandbox" | "production";
export type Provider = "stripe" | "paypal" | "mollie" | "klarna" | "app_store" | "play_store" | "manual";
export type CheckoutProvider = "auto" | "stripe" | "paypal" | "mollie" | "klarna";
export type Platform = "web" | "ios" | "android";
export type ProductKind = "subscription" | "consumable" | "non_consumable" | "physical";
export type EntitlementKind = "feature" | "credits";
export type Interval = "day" | "week" | "month" | "year";
export type SubscriptionStatus =
  | "pending"
  | "trialing"
  | "active"
  | "grace_period"
  | "past_due"
  | "paused"
  | "expired"
  | "revoked"
  | (string & {});
export type Ownership = "purchased" | "family_shared" | (string & {});

export interface CustomerRef {
  id: string;
  app_user_id: string;
  /**
   * Webhooks: other ids of the same customer, merged after the sign-in or
   * imported. An account of yours may be named here only.
   */
  aliases?: string[];
}

export interface Customer extends CustomerRef {
  email?: string;
  display_name?: string;
  country?: string;
  locale?: string;
  attributes?: Record<string, unknown>;
  is_anonymous: boolean;
  referral_code?: string;
  first_seen_at: Timestamp;
  last_seen_at: Timestamp;
  erased_at?: Timestamp | null;
  /** What the buyer entered at a checkout. */
  billing_country?: string;
  tax_id?: string;
}

/** One thing the customer may use. Ask for these, never for products or prices. */
export interface Entitlement {
  identifier: string;
  active: boolean;
  /** subscription, order, manual, referral ... */
  source: string;
  since: Timestamp;
  /** null: lifetime. */
  expires_at: Timestamp | null;
  will_renew?: boolean;
  status?: SubscriptionStatus;
  provider?: Provider;
  ownership?: Ownership;
}

export interface Subscription {
  id: string;
  provider: Provider;
  external_id: string;
  status: SubscriptionStatus;
  ownership: Ownership;
  auto_renew: boolean;
  quantity: number;
  currency: string;
  amount_minor: number;
  product?: string;
  product_id: string | null;
  product_name?: string;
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
  management_url?: string;
  /** A plan change waiting for the end of the period: the coming price and when it applies. */
  pending_price_id?: string | null;
  pending_external_product_id?: string;
  pending_change_at?: Timestamp | null;
}

export interface OrderItem {
  product_id: string | null;
  price_id: string | null;
  description: string;
  quantity: number;
  unit_amount_minor: number;
}

export interface Order {
  id: string;
  provider: Provider;
  external_id: string;
  status: "pending" | "paid" | "partially_refunded" | "refunded" | "disputed" | "failed" | "canceled" | (string & {});
  ownership: Ownership;
  currency: string;
  total_minor: number;
  tax_minor: number;
  discount_minor: number;
  refunded_minor: number;
  paid_at: Timestamp | null;
  created_at: Timestamp;
  items: OrderItem[];
}

export interface Transaction {
  id: string;
  provider: Provider;
  external_id: string;
  kind: "charge" | "refund" | "chargeback" | "chargeback_reversal" | (string & {});
  status: "pending" | "succeeded" | "failed" | (string & {});
  amount_minor: number;
  currency: string;
  payment_method: string;
  reason: string;
  occurred_at: Timestamp;
  subscription_id: string | null;
  order_id: string | null;
  /** The provider's documents for the buyer; empty when it has none. */
  receipt_url?: string;
  invoice_url?: string;
  invoice_pdf?: string;
}

export type GrantStatus = "scheduled" | "active" | "expired" | "revoked" | (string & {});

export interface Grant {
  id: string;
  entitlement: string;
  /** subscription, order, manual, referral or comp. */
  source: "subscription" | "order" | "manual" | "referral" | "comp" | (string & {});
  /** For source `comp`. */
  comp_id?: string;
  starts_at: Timestamp;
  expires_at: Timestamp | null;
  note: string;
  revoked_at: Timestamp | null;
  revoke_reason: string;
  status: GrantStatus;
  /** true for manual and referral grants: updateGrant / revokeGrant work on them. */
  editable: boolean;
}

/** A catalogue product given for free. */
export interface Comp {
  id: string;
  product: string;
  product_name: string;
  price_id: string | null;
  interval: string;
  interval_count: number;
  starts_at: Timestamp;
  expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
  revoke_reason: string;
  note: string;
  status: GrantStatus;
  next_refill_at: Timestamp | null;
  created_at: Timestamp;
}

export type CreditGrantInterval = "once" | "day" | "week" | "month" | "year";
export type CreditGrantMode = "add" | "top_up";

/** Credits booked once or every period. */
export interface CreditGrant {
  id: string;
  entitlement: string;
  amount: number;
  interval: CreditGrantInterval;
  mode: CreditGrantMode;
  starts_at: Timestamp;
  ends_at: Timestamp | null;
  /** "period", a length like "30d", or "" for none. */
  expires_after: string;
  expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
  revoke_reason: string;
  note: string;
  status: "scheduled" | "active" | "ended" | "revoked" | (string & {});
  next_booking_at: Timestamp | null;
  periods_booked: number;
  created_at: Timestamp;
}

/** Credits that lapse, with what is left of the booking. */
export interface ExpiringCredit {
  entitlement: string;
  amount: number;
  expires_at: Timestamp;
  lot_id: string;
}

/** Everything a customer was given. */
export interface CustomerGrants {
  customer: CustomerRef;
  grants: Grant[];
  comps: Comp[];
  credit_grants: CreditGrant[];
  expiring_credits: ExpiringCredit[];
}

export interface CreditBooking {
  entitlement: string;
  delta: number;
  /** e.g. purchase, manual, consumption, grant (a comp or credit grant), expired. */
  reason: string;
  note: string;
  created_at: Timestamp;
  /** When added credits lapse; expired_at when they did. */
  expires_at?: Timestamp | null;
  expired_at?: Timestamp | null;
  /** The comp or credit grant that booked it. */
  grant_id?: string | null;
}

/** The provider's documents of one charge, for a "Download invoice" button. A link it does not have is empty. */
export interface Receipt {
  id: string;
  provider: Provider;
  amount_minor: number;
  currency: string;
  status: string;
  occurred_at: Timestamp;
  receipt_url: string;
  invoice_url: string;
  invoice_pdf: string;
}

/** A subscription of an erased customer. */
export type ErasedSubscription = { id: string; provider: Provider };

/** The outcome of a GDPR erasure. */
export type EraseResult = {
  erased: boolean;
  customer_id: string;
  /** Subscriptions that no longer renew. Missing when the customer had been erased before. */
  renewals_stopped?: ErasedSubscription[];
  /** Only the buyer can end these (App Store after a forced erasure). Tell them. */
  still_renewing?: ErasedSubscription[];
};

/** Everything about one customer (server view). */
export interface CustomerInfo {
  customer: Customer;
  entitlements: Record<string, Entitlement>;
  credits: Record<string, number>;
  subscriptions: Subscription[];
  orders: Order[];
  transactions?: Transaction[];
  grants?: Grant[];
  comps?: Comp[];
  credit_grants?: CreditGrant[];
  expiring_credits?: ExpiringCredit[];
  credit_ledger?: CreditBooking[];
  aliases?: string[];
  provider_accounts?: { provider: Provider; external_customer_id: string }[];
  /** Charges that have a receipt or an invoice. */
  receipts?: Receipt[];
  generated_at: Timestamp;
}

/** What an app sees about its own customer (client view). */
export interface ClientCustomerInfo {
  customer: Pick<Customer, "id" | "app_user_id" | "is_anonymous" | "first_seen_at" | "last_seen_at" | "referral_code">;
  entitlements: Record<string, Entitlement>;
  credits: Record<string, number>;
  /** Credits that lapse, earliest first. */
  expiring_credits?: ExpiringCredit[];
  subscriptions: Subscription[];
  orders: Order[];
  /** Charges that have a receipt or an invoice. */
  receipts?: Receipt[];
  generated_at: Timestamp;
}

export interface CustomerSession {
  token: string;
  expires_at: Timestamp;
  customer: CustomerRef;
}

export interface Price {
  id: string;
  currency: string;
  amount_minor: number;
  interval?: Interval | "";
  interval_count: number;
  trial_days: number;
}

export interface PriceInput {
  currency: string;
  amount_minor: number;
  interval?: Interval;
  interval_count?: number;
  trial_days?: number;
  nickname?: string;
}

export interface ProductEntitlementInput {
  identifier: string;
  /** Credits per purchase or billing period, only for credit entitlements. */
  credits?: number;
  /**
   * What a refill does with the balance: "accumulate" (default) adds to it, "reset" starts from zero, bought
   * top-ups included, "reset_plan" takes back only what is left of the plan's own credits.
   */
  credit_policy?: "accumulate" | "reset" | "reset_plan";
  /** "month" refills credits every month even on yearly plans. */
  credit_interval?: "period" | "month";
}

export interface ProductInput {
  identifier: string;
  name: string;
  kind: ProductKind;
  description?: string;
  image_url?: string;
  tax_category?: string;
  entitlements?: ProductEntitlementInput[];
  prices?: PriceInput[];
  metadata?: Record<string, unknown>;
  /** What existing owners get when the entitlements change: apply_now (default), at_renewal or keep. */
  existing_owners?: "apply_now" | "at_renewal" | "keep";
  /** Emit customer.product_changed for every affected owner. */
  notify?: boolean;
  /** Also take removed entitlements from one-time buyers. Off by default. */
  remove_from_lifetime?: boolean;
  /**
   * Only customers who hold this entitlement may buy the product, e.g. "pro" for a credit top-up. Others get
   * 409 `entitlement_required_to_buy` at the checkout. Omit to keep the current rule, "" to remove it.
   */
  requires_entitlement?: string;
}

export interface ProductResult {
  id: string;
  identifier: string;
  /** The entitlement a buyer must hold, "" if everybody may buy. */
  requires_entitlement?: string;
  prices: Price[];
}

/** Charges per payment method in one currency. */
export interface PaymentMethodRevenue {
  /** The provider's name for the method, "" if it named none. */
  payment_method: string;
  currency: string;
  amount_minor: number;
  payments: number;
}

/** One of the five products with the highest net revenue per currency. */
export interface TopProduct {
  /** "" for purchases no product is mapped to. */
  product_name: string;
  currency: string;
  amount_minor: number;
  payments: number;
}

/** One of the five customers with the highest net revenue per currency. */
export interface TopCustomer {
  app_user_id: string;
  email: string | null;
  currency: string;
  amount_minor: number;
  payments: number;
  /** Providers they paid with, comma separated. */
  providers: string;
}

export interface Package {
  identifier: string;
  price_id: string;
  amount_minor: number;
  currency: string;
  interval?: Interval | "";
  interval_count?: number;
  trial_days?: number;
  product: {
    id: string;
    identifier: string;
    name: string;
    description: string;
    image_url: string;
    kind: ProductKind;
    /** The entitlement a customer must hold to buy it (see `BillstratoClient.canBuy`), "" if everybody may. */
    requires_entitlement?: string;
  };
  /** Product ids in the App Store and Google Play, when mapped. */
  store_ids: Partial<Record<"app_store" | "play_store", string>> | null;
}

export interface Offering {
  identifier: string;
  name: string;
  is_default: boolean;
  metadata: Record<string, unknown>;
  packages: Package[];
}

export interface Paywall {
  offerings: Offering[];
  /** Web checkout providers connected in this environment. */
  checkout_providers: string[];
}

export interface CheckoutItem {
  /** A catalog price. */
  price_uuid?: string;
  quantity?: number;
  /** Ad-hoc item (server only): name, amount and currency instead of a price. */
  name?: string;
  amount_minor?: number;
  currency?: string;
  physical?: boolean;
}

export interface Checkout {
  id: string;
  /** The provider's own payment page. Redirect the customer there. */
  url: string;
  provider: string;
  mode: "payment" | "subscription";
  currency: string;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  expires_at: Timestamp;
  /** true when an identical open checkout was returned instead of a new one. */
  reused?: boolean;
  /** VAT in total_minor, and how prices are shown. Missing on a reused checkout. */
  tax_minor?: number;
  tax_behavior?: "inclusive" | "exclusive";
}

export interface ManageLink {
  /** One link: forwards to the Stripe portal, PayPal, the App Store, Google Play or Billstrato's page. */
  url: string;
  /** The provider's page itself, when there is exactly one subscription. */
  direct_url: string | null;
  kind: string;
  token: string;
  expires_at: Timestamp;
  /** Personal one-click page where this customer cancels (BGB 312k), without typing a name. */
  cancel_url?: string;
  /** Personal one-click page where this customer withdraws (BGB 356a). */
  withdraw_url?: string;
  /** Personal page where this customer picks a cheaper plan from the end of the period on (Stripe, Mollie). */
  change_url?: string;
}

export type ResolvedDiscount =
  | { kind: "checkout_discount"; code: string; discount_type: "percentage" | "fixed_amount"; percent_bps: number; amount_minor: number; currency: string; hint: string }
  | { kind: "apple_offer_code"; code: string; store_product_id: string; offer_code: string; one_time: boolean; redeem_url: string; expires_at?: Timestamp }
  | { kind: "apple_promotional_offer"; code: string; store_product_id: string; offer_id: string; signature: PromotionalOfferSignature }
  | { kind: "google_offer"; code: string; store_product_id: string; offer_id: string; base_plan_id: string };

export interface PromotionalOfferSignature {
  key_id: string;
  nonce: string;
  timestamp: number;
  signature: string;
  /** Pass as appAccountToken to StoreKit. It is the Billstrato customer id. */
  app_account_token: string;
}

export interface ReferralAttribution {
  attributed: boolean;
  reason?: string;
  [key: string]: unknown;
}

export interface ProjectContext {
  api_version: string;
  environment: Environment;
  key_preset: "full" | "commerce" | "read_only";
  project: { id: string; name: string; slug: string; kind: string; default_currency: string; country: string };
  /** The workspace shows names, e-mail addresses and the like to its AI clients. Hide them from an AI agent of your own otherwise. */
  ai_clients_see_personal_data?: boolean;
  /** The VAT that checkouts and receipts carry. */
  tax?: ProjectTax;
}

export interface ProjectTax {
  /** Prices hold the VAT, or it comes on top. */
  behavior: "inclusive" | "exclusive";
  /** Basis points: 1900 is 19 %. 0 charges none. */
  rate_bps: number;
  reduced_rate_bps: number;
  /** Stripe Tax works out the VAT. */
  automatic?: boolean;
  /** The note next to a price, e.g. "inkl. MwSt." or "Endpreis". */
  note_de: string;
  note_en: string;
}

export interface Page<T> {
  data: T[];
  /** Offset for the next page, or null at the end. */
  next_offset: number | null;
}

/** A scheduled price change, as the customer sees it. */
export interface PriceChange {
  open: boolean;
  status?: string;
  mode?: "notify" | "opt_in";
  effective_at?: Timestamp;
  /** true while the customer still has to say yes or no. */
  needs_answer?: boolean;
  product?: string;
  currency?: string;
  interval?: string;
  interval_count?: number;
  old_amount_minor?: number;
  new_amount_minor?: number;
  renews_at?: Timestamp | null;
  test?: boolean;
  merchant?: Record<string, unknown>;
}

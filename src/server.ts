import { NotFoundError } from "./errors.js";
import { Transport, serverUserAgent, type CallOptions, type Query, type TransportOptions } from "./http.js";
import type {
  Checkout,
  CheckoutItem,
  CheckoutProvider,
  Comp,
  CreditGrant,
  CreditGrantInterval,
  CreditGrantMode,
  CustomerGrants,
  CustomerInfo,
  CustomerSession,
  EntitlementKind,
  EraseResult,
  Grant,
  GrantStatus,
  ManageLink,
  Page,
  PaymentMethodRevenue,
  ProductInput,
  ProductResult,
  ProjectContext,
  Provider,
  Timestamp,
  TopCustomer,
  TopProduct,
} from "./types.js";
import { constructEvent, verifySignature, sign, type VerifyOptions } from "./webhooks.js";

export interface BillstratoOptions extends TransportOptions {
  /** Only for tools that run on a trusted machine with a DOM (Electron main window, Tauri). Never in a public web app. */
  dangerouslyAllowBrowser?: boolean;
}

type Json = Record<string, unknown>;
type StoreName = "app_store" | "play_store";

/** Reads one page of a list route and says where the next one starts. */
async function page<T>(t: Transport, path: string, query: Query, limit: number, offset: number, o?: CallOptions): Promise<Page<T>> {
  const data = await t.request<T[]>({ method: "GET", path, query: { ...query, max_entries: limit, entry_offset: offset }, options: o });
  const list = Array.isArray(data) ? data : [];
  return { data: list, next_offset: list.length === limit ? offset + limit : null };
}

/** Iterates every row of a list route, page by page. */
async function* all<T>(t: Transport, path: string, query: Query, limit = 100): AsyncGenerator<T> {
  let offset: number | null = 0;
  while (offset !== null) {
    const p: Page<T> = await page<T>(t, path, query, limit, offset);
    yield* p.data;
    offset = p.next_offset;
  }
}

interface ListParams {
  limit?: number;
  offset?: number;
  search?: string;
}

class Resource {
  constructor(protected readonly t: Transport) {}
  protected get<T>(path: string, query?: Query, o?: CallOptions) {
    return this.t.request<T>({ method: "GET", path, query, options: o });
  }
  /** retrySafe: repeating cannot double anything. idem: the route deduplicates by Idempotency-Key. */
  protected post<T>(path: string, body: Json, o?: CallOptions, flags: { retrySafe?: boolean; idem?: boolean } = {}) {
    return this.t.request<T>({ method: "POST", path, body, options: o, retrySafe: flags.retrySafe, idempotencyHeader: flags.idem });
  }
}

// --- Customers -------------------------------------------------------------------------------

export interface CustomerUpsert {
  email?: string;
  display_name?: string;
  /** ISO 3166-1 alpha-2, decides tax and payment methods. */
  country?: string;
  locale?: string;
  attributes?: Record<string, unknown>;
}

export interface CustomerListRow {
  uuid: string;
  app_user_id: string;
  email: string;
  display_name: string;
  country: string;
  is_anonymous: boolean;
  first_seen_at: Timestamp;
  last_seen_at: Timestamp;
  active_subscriptions: number;
  lifetime_value: { currency: string; amount_minor: number }[];
  entitlements: string[];
  credits: Record<string, number>;
}

export interface CreditsResult {
  balance: number;
  entitlement: string;
  /** true when this idempotency key was booked before; nothing changed. */
  replayed: boolean;
}

/** A point in time: an ISO 8601 string or a Date (sent as UTC). */
export type When = Timestamp | Date;

export interface GrantResult {
  id: string;
  entitlement: string;
  starts_at: Timestamp;
  expires_at: Timestamp | null;
  status: GrantStatus;
}

/** Answer to revoking one grant, comp or credit grant. `revoked` is false when it already was. */
export interface RevokedResult {
  id: string;
  /** Not for comps. */
  entitlement?: string;
  revoked: boolean;
}

export interface CompCreate {
  /** Product identifier. `product` or `priceId` is required. */
  product?: string;
  /** Picks the billing interval for the credit refills. */
  priceId?: string;
  startsAt?: When;
  /** `expiresAt` or `days` ends the comp; neither = until revoked. */
  expiresAt?: When;
  days?: number;
  note?: string;
}

export interface CreditGrantCreate {
  /** once (default), day, week, month or year. */
  interval?: CreditGrantInterval;
  /** add (default): books `amount` each period. top_up: raises the balance to `amount`, never lowers it. */
  mode?: CreditGrantMode;
  startsAt?: When;
  /** No booking from then on. None = until revoked. */
  endsAt?: When;
  /** Each booking lapses: "period" (end of its period) or a length like "30d", "2w", "3m", "1y". */
  expiresAfter?: string;
  /** All bookings lapse then. */
  expiresAt?: When;
  note?: string;
}

export interface CreditGrantUpdate {
  amount?: number;
  mode?: CreditGrantMode;
  /** A time in the past stops further bookings. */
  endsAt?: When;
  /** Removes the end. */
  untilRevoked?: boolean;
  /** "period", a length like "30d", or "none" to remove it. */
  expiresAfter?: string;
  expiresAt?: When;
  note?: string;
}

/** Changes the end or the note of a grant or comp. */
export interface PeriodUpdate {
  /** A time in the past ends it now. */
  expiresAt?: When;
  /** Removes the end. Not together with `expiresAt`. */
  untilRevoked?: boolean;
  note?: string;
}

export class Customers extends Resource {
  /** Everything about one customer: entitlements, credits, subscriptions, orders, transactions. */
  info(appUserId: string, o?: CallOptions) {
    return this.get<CustomerInfo>("/customers/info", { app_user_id: appUserId }, o);
  }

  /** Like info, but `null` instead of a NotFoundError for unknown customers. */
  async find(appUserId: string, o?: CallOptions): Promise<CustomerInfo | null> {
    try {
      return await this.info(appUserId, o);
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  }

  /** The one question your app asks: may this customer use `entitlement` right now? */
  async hasEntitlement(appUserId: string, entitlement: string, o?: CallOptions): Promise<boolean> {
    const info = await this.find(appUserId, o);
    return info?.entitlements[entitlement]?.active === true;
  }

  /** Creates the customer or updates the given fields. Your user id is the key. */
  upsert(appUserId: string, fields: CustomerUpsert = {}, o?: CallOptions) {
    return this.post<CustomerInfo>("/customers/upsert", { app_user_id: appUserId, ...fields }, o, { retrySafe: true });
  }

  /** A short-lived token for the browser or app (with the publishable key). Default 60 minutes. */
  createSession(appUserId: string, opts: { ttlMinutes?: number } = {}, o?: CallOptions) {
    return this.post<CustomerSession>("/customers/session", { app_user_id: appUserId, ttl_minutes: opts.ttlMinutes }, o, { retrySafe: true });
  }

  /**
   * Gives an entitlement for free: until revoked, for `days`, or until `expiresAt`. A future `startsAt`
   * schedules it (status "scheduled"); the entitlement unlocks then.
   */
  grant(appUserId: string, entitlement: string, opts: { days?: number; startsAt?: When; expiresAt?: When; note?: string } = {}, o?: CallOptions) {
    return this.post<GrantResult>(
      "/customers/grant",
      { app_user_id: appUserId, entitlement, days: opts.days, starts_at: opts.startsAt, expires_at: opts.expiresAt, note: opts.note },
      o,
      { idem: true },
    );
  }

  /** Everything the customer was given: grants (with source and status), comps, credit grants and credits that lapse. */
  grants(appUserId: string, o?: CallOptions) {
    return this.get<CustomerGrants>("/customers/grants", { app_user_id: appUserId }, o);
  }

  /** Changes the end or the note of one manual or referral grant. Others answer ConflictError `grant_not_editable`. */
  updateGrant(grantId: string, opts: PeriodUpdate, o?: CallOptions) {
    return this.post<Grant>("/customers/grants/update", { grant_uuid: grantId, expires_at: opts.expiresAt, until_revoked: opts.untilRevoked || undefined, note: opts.note }, o, { retrySafe: true });
  }

  /** Ends one manual or referral grant now. */
  revokeGrant(grantId: string, opts: { reason?: string } = {}, o?: CallOptions) {
    return this.post<RevokedResult>("/customers/grants/revoke", { grant_uuid: grantId, reason: opts.reason }, o, { retrySafe: true });
  }

  /** Gives a catalogue product for free: its feature entitlements, and its credits each period like a subscription. No payment, no fee. */
  createComp(appUserId: string, opts: CompCreate, o?: CallOptions) {
    return this.post<Comp>(
      "/customers/comps/create",
      { app_user_id: appUserId, product: opts.product, price_uuid: opts.priceId, starts_at: opts.startsAt, expires_at: opts.expiresAt, days: opts.days, note: opts.note },
      o,
      { idem: true },
    );
  }

  /** Changes the end or the note of a comp and all its grants. */
  updateComp(compId: string, opts: PeriodUpdate, o?: CallOptions) {
    return this.post<Comp>("/customers/comps/update", { comp_uuid: compId, expires_at: opts.expiresAt, until_revoked: opts.untilRevoked || undefined, note: opts.note }, o, { retrySafe: true });
  }

  /** Ends all grants of a comp now and stops its refills. Credits already booked stay. */
  revokeComp(compId: string, opts: { reason?: string } = {}, o?: CallOptions) {
    return this.post<RevokedResult>("/customers/comps/revoke", { comp_uuid: compId, reason: opts.reason }, o, { retrySafe: true });
  }

  /** Books credits automatically, once or every period. */
  createCreditGrant(appUserId: string, entitlement: string, amount: number, opts: CreditGrantCreate = {}, o?: CallOptions) {
    return this.post<CreditGrant>(
      "/customers/credit_grants/create",
      {
        app_user_id: appUserId,
        entitlement,
        amount,
        interval: opts.interval,
        mode: opts.mode,
        starts_at: opts.startsAt,
        ends_at: opts.endsAt,
        expires_after: opts.expiresAfter,
        expires_at: opts.expiresAt,
        note: opts.note,
      },
      o,
      { idem: true },
    );
  }

  /** Changes a credit grant from its next booking on; bookings already made keep their amount and expiry. */
  updateCreditGrant(creditGrantId: string, opts: CreditGrantUpdate, o?: CallOptions) {
    return this.post<CreditGrant>(
      "/customers/credit_grants/update",
      {
        credit_grant_uuid: creditGrantId,
        amount: opts.amount,
        mode: opts.mode,
        ends_at: opts.endsAt,
        until_revoked: opts.untilRevoked || undefined,
        expires_after: opts.expiresAfter,
        expires_at: opts.expiresAt,
        note: opts.note,
      },
      o,
      { retrySafe: true },
    );
  }

  /** Stops further bookings of a credit grant. Credits already booked stay and lapse as booked. */
  revokeCreditGrant(creditGrantId: string, opts: { reason?: string } = {}, o?: CallOptions) {
    return this.post<RevokedResult>("/customers/credit_grants/revoke", { credit_grant_uuid: creditGrantId, reason: opts.reason }, o, { retrySafe: true });
  }

  /** Ends manual grants of an entitlement. Paid access stays. */
  revoke(appUserId: string, entitlement: string, opts: { reason?: string } = {}, o?: CallOptions) {
    return this.post<Json>("/customers/revoke", { app_user_id: appUserId, entitlement, reason: opts.reason }, o, { retrySafe: true });
  }

  /**
   * Books credits. Positive adds, negative consumes. The key makes it count once, also under retries
   * and in parallel; a booking never takes the balance below zero (PaymentRequiredError `insufficient_credits`, 402).
   */
  adjustCredits(appUserId: string, entitlement: string, delta: number, idempotencyKey: string, opts: { note?: string; expiresAt?: When } = {}, o?: CallOptions) {
    if (!Number.isInteger(delta) || delta === 0) throw new TypeError("delta must be a non-zero integer");
    if (!idempotencyKey) throw new TypeError("credits need an idempotency key, e.g. the id of what was used");
    return this.post<CreditsResult>(
      "/customers/credits",
      { app_user_id: appUserId, entitlement, delta, idempotency_key_body: idempotencyKey, note: opts.note, expires_at: opts.expiresAt },
      o,
      { retrySafe: true },
    );
  }

  /** Adds credits, e.g. a bonus. With `expiresAt` what is not spent by then lapses. */
  addCredits(appUserId: string, entitlement: string, amount: number, idempotencyKey: string, opts?: { note?: string; expiresAt?: When }, o?: CallOptions) {
    return this.adjustCredits(appUserId, entitlement, Math.abs(amount), idempotencyKey, opts, o);
  }

  /** Consumes credits for something the customer used. Use the id of that thing as the key. */
  consumeCredits(appUserId: string, entitlement: string, amount: number, idempotencyKey: string, opts?: { note?: string }, o?: CallOptions) {
    return this.adjustCredits(appUserId, entitlement, -Math.abs(amount), idempotencyKey, opts, o);
  }

  /** Moves everything of an anonymous customer into a signed-in one. */
  alias(fromAppUserId: string, toAppUserId: string, o?: CallOptions) {
    return this.post<Json>("/customers/alias", { from_app_user_id: fromAppUserId, to_app_user_id: toAppUserId }, o, { retrySafe: true });
  }

  /** Everything stored about the customer (GDPR Art. 15/20). */
  export(appUserId: string, o?: CallOptions) {
    return this.get<Json>("/customers/export", { app_user_id: appUserId }, o);
  }

  /**
   * Erases personal data (GDPR Art. 17). Stops renewals at the provider first. Answers ConflictError
   * `active_store_subscription` while an App Store subscription renews, unless `force`.
   */
  erase(appUserId: string, opts: { force?: boolean } = {}, o?: CallOptions) {
    return this.post<EraseResult>("/customers/erase", { app_user_id: appUserId, force: opts.force }, o, { retrySafe: true });
  }

  /** One page of customers, newest activity first. */
  list(params: ListParams = {}, o?: CallOptions) {
    return page<CustomerListRow>(this.t, "/console_customers/list", { search: params.search }, params.limit ?? 50, params.offset ?? 0, o);
  }

  /** Every customer: `for await (const c of billstrato.customers.listAll()) ...` */
  listAll(params: Omit<ListParams, "limit" | "offset"> = {}) {
    return all<CustomerListRow>(this.t, "/console_customers/list", { search: params.search });
  }

  /** Number of customers in this environment, and how many of them are anonymous. */
  count(o?: CallOptions) {
    return this.get<{ total: number; anonymous: number }>("/console_customers/count", undefined, o);
  }
}

// --- Checkout, subscriptions, refunds ---------------------------------------------------------

export interface CheckoutCreate {
  appUserId: string;
  /** "auto" picks a connected provider that can sell this. Klarna sells one-time items only. */
  provider?: CheckoutProvider;
  items: CheckoutItem[];
  successUrl: string;
  cancelUrl: string;
  discountCode?: string;
  paymentMethods?: string[];
  locale?: string;
  metadata?: Record<string, unknown>;
  /**
   * Your server has checked itself that this customer may buy products with `requires_entitlement`, for example
   * because it gave them the plan and Billstrato does not know about it.
   */
  eligibilityChecked?: boolean;
}

export class CheckoutSessions extends Resource {
  /** Starts a hosted checkout. Redirect the customer to `url`: it is the provider's own payment page. */
  create(p: CheckoutCreate, o?: CallOptions) {
    return this.post<Checkout>(
      "/checkout/create",
      {
        app_user_id: p.appUserId,
        provider: p.provider ?? "auto",
        items: p.items,
        success_url: p.successUrl,
        cancel_url: p.cancelUrl,
        discount_code: p.discountCode,
        payment_methods: p.paymentMethods,
        locale: p.locale,
        metadata: p.metadata,
        eligibility_checked: p.eligibilityChecked,
      },
      o,
      { idem: true },
    );
  }
}

export interface SubscriptionListRow extends Json {
  id?: string;
  uuid?: string;
  status: string;
  provider: Provider;
}

export class Subscriptions extends Resource {
  /** `at_period_end` (default) keeps access until the paid period ends; `immediately` ends it now. */
  cancel(subscriptionId: string, opts: { mode?: "at_period_end" | "immediately"; reason?: string } = {}, o?: CallOptions) {
    return this.post<Json>("/subscriptions/cancel", { subscription_uuid: subscriptionId, mode: opts.mode ?? "at_period_end", reason: opts.reason }, o, { retrySafe: true });
  }
  /** Undoes a cancellation at period end, or a pause. */
  resume(subscriptionId: string, o?: CallOptions) {
    return this.post<Json>("/subscriptions/resume", { subscription_uuid: subscriptionId }, o, { retrySafe: true });
  }
  /** Pauses collection (Stripe, PayPal). */
  pause(subscriptionId: string, opts: { resumesAt?: Timestamp } = {}, o?: CallOptions) {
    return this.post<Json>("/subscriptions/pause", { subscription_uuid: subscriptionId, resumes_at: opts.resumesAt }, o, { retrySafe: true });
  }
  /** Gives free days. Not retried automatically, because each call adds days. */
  extend(subscriptionId: string, days: number, o?: CallOptions) {
    return this.post<Json>("/subscriptions/extend", { subscription_uuid: subscriptionId, days }, o);
  }
  /**
   * Moves to another price. `effective: "period_end"` waits for the end of the paid period (a downgrade: the
   * subscription shows `pending_price_id` until then; the current price drops a scheduled change). Mollie always
   * switches at the next payment; PayPal answers with `approval_url`, where the customer agrees first.
   */
  change(subscriptionId: string, priceId: string, opts: { proration?: "prorate" | "none"; effective?: "now" | "period_end" } = {}, o?: CallOptions) {
    return this.post<Json>("/subscriptions/change", { subscription_uuid: subscriptionId, price_uuid: priceId, proration: opts.proration, effective: opts.effective }, o, { retrySafe: true });
  }
  /**
   * One link where the customer manages or cancels at the provider that bills them: Stripe portal, PayPal,
   * App Store, Google Play, or Billstrato's page for Mollie. Valid 1 to 720 hours, default 24.
   */
  /** Records the customer's answer to an opt-in price increase collected in your app. A no ends the subscription with the paid period. */
  decidePriceChange(subscriptionId: string, accept: boolean, o?: CallOptions) {
    return this.post<{ status: string; effective_at?: Timestamp }>("/subscriptions/price_change/decide", { subscription_uuid: subscriptionId, accept }, o, { retrySafe: true });
  }
  manageLink(appUserId: string, opts: { subscriptionId?: string; returnUrl?: string; expiresInHours?: number } = {}, o?: CallOptions) {
    return this.post<ManageLink>(
      "/subscriptions/manage_link",
      { app_user_id: appUserId, subscription_uuid: opts.subscriptionId, return_url: opts.returnUrl, expires_in_hours: opts.expiresInHours },
      o,
      { retrySafe: true },
    );
  }
  list(params: ListParams & { status?: string; provider?: Provider } = {}, o?: CallOptions) {
    return page<SubscriptionListRow>(this.t, "/console_commerce/subscriptions", { search: params.search, status: params.status, provider: params.provider }, params.limit ?? 50, params.offset ?? 0, o);
  }
  listAll(params: { search?: string; status?: string; provider?: Provider } = {}) {
    return all<SubscriptionListRow>(this.t, "/console_commerce/subscriptions", params);
  }
}

export class Orders extends Resource {
  list(params: ListParams & { status?: string; provider?: Provider } = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_commerce/orders", { search: params.search, status: params.status, provider: params.provider }, params.limit ?? 50, params.offset ?? 0, o);
  }
  listAll(params: { search?: string; status?: string; provider?: Provider } = {}) {
    return all<Json>(this.t, "/console_commerce/orders", params);
  }
}

export class Transactions extends Resource {
  list(params: ListParams & { kind?: string; provider?: Provider } = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_commerce/transactions", { search: params.search, kind: params.kind, provider: params.provider }, params.limit ?? 50, params.offset ?? 0, o);
  }
  listAll(params: { search?: string; kind?: string; provider?: Provider } = {}) {
    return all<Json>(this.t, "/console_commerce/transactions", params);
  }
}

export class Refunds extends Resource {
  /** Refunds a charge in full, or `amountMinor` of it. `revokeAccess` also ends what it paid for. */
  create(transactionId: string, opts: { amountMinor?: number; reason?: string; revokeAccess?: boolean } = {}, o?: CallOptions) {
    return this.post<Json>("/refunds/create", { transaction_uuid: transactionId, amount_minor: opts.amountMinor, reason: opts.reason, revoke_access: opts.revokeAccess }, o, { idem: true });
  }
}

// --- Catalog --------------------------------------------------------------------------------

export interface DiscountInput {
  code: string;
  name: string;
  discount_type: "percentage" | "fixed_amount";
  /** 2000 = 20 %. */
  percent_bps?: number;
  amount_minor?: number;
  currency?: string;
  duration?: "once" | "repeating" | "forever";
  duration_months?: number;
  product_identifier?: string;
  max_redemptions?: number;
  expires_at?: Timestamp;
  /** How often one customer may use the code; open checkouts count until they expire. */
  max_per_customer?: number;
  /** Only for customers who never paid in this project. On a code for one subscription product, one-time purchases do not count. */
  first_purchase_only?: boolean;
}

export interface StoreOfferInput {
  code: string;
  store: StoreName;
  kind: "offer_code_pool" | "custom_offer_code" | "promotional_offer" | "developer_offer";
  store_product_id: string;
  offer_id?: string;
  base_plan_id?: string;
  reference_name?: string;
  custom_code?: string;
  active?: boolean;
  low_watermark?: number;
  batch_size?: number;
  batch_validity_days?: number;
  daily_issue_cap?: number;
  quarterly_budget?: number;
}

export interface PackageInput {
  identifier: string;
  price_uuid: string;
}

class Products extends Resource {
  /** Declarative: send it on every deploy. Same prices keep their id, a changed amount becomes a new price. */
  upsert(p: ProductInput, o?: CallOptions) {
    return this.post<ProductResult>("/catalog/products/upsert", { ...p }, o, { retrySafe: true, idem: true });
  }
  /** How many subscribers and lifetime buyers own a product, before you change it. */
  owners(identifier: string, o?: CallOptions) {
    return this.get<{ product: string; subscribers: number; lifetime_buyers: number; policies: string[] }>("/catalog/products/owners", { identifier }, o);
  }
  archive(identifier: string, o?: CallOptions) {
    return this.post<Json>("/catalog/products/archive", { identifier }, o, { retrySafe: true });
  }
  list(params: ListParams = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_catalog/products", { search: params.search }, params.limit ?? 100, params.offset ?? 0, o);
  }
}

class Entitlements extends Resource {
  upsert(p: { identifier: string; display_name: string; description?: string; kind?: EntitlementKind }, o?: CallOptions) {
    return this.post<{ id: string; identifier: string; kind: EntitlementKind }>("/catalog/entitlements/upsert", { ...p }, o, { retrySafe: true, idem: true });
  }
  delete(identifier: string, o?: CallOptions) {
    return this.post<Json>("/catalog/entitlements/delete", { identifier }, o, { retrySafe: true });
  }
  list(o?: CallOptions) {
    return this.get<Json[]>("/console_catalog/entitlements", undefined, o);
  }
}

class Offerings extends Resource {
  upsert(p: { identifier: string; name: string; packages: PackageInput[]; is_default?: boolean; metadata?: Record<string, unknown> }, o?: CallOptions) {
    return this.post<{ id: string; identifier: string }>("/catalog/offerings/upsert", { ...p }, o, { retrySafe: true });
  }
  delete(identifier: string, o?: CallOptions) {
    return this.post<Json>("/catalog/offerings/delete", { identifier }, o, { retrySafe: true });
  }
  list(o?: CallOptions) {
    return this.get<Json[]>("/console_catalog/offerings", undefined, o);
  }
}

class StoreOffers extends Resource {
  /** Links a promotion code to an App Store or Google Play offer. */
  upsert(p: StoreOfferInput, o?: CallOptions) {
    return this.post<Json>("/catalog/discounts/store_offers/upsert", { ...p }, o, { retrySafe: true });
  }
  remove(code: string, store: StoreName, o?: CallOptions) {
    return this.post<Json>("/catalog/discounts/store_offers/remove", { code, store }, o, { retrySafe: true });
  }
  /** Store offers with the code stock. Never the codes themselves. */
  list(o?: CallOptions) {
    return this.get<Json>("/catalog/discounts/store_offers", undefined, o);
  }
  /** Orders one-time-use offer codes from App Store Connect now. Not retried: each call orders codes. */
  requestCodes(code: string, opts: { numberOfCodes?: number } = {}, o?: CallOptions) {
    return this.post<Json>("/catalog/discounts/store_offers/request_codes", { code, number_of_codes: opts.numberOfCodes }, o);
  }
  /** Adds codes from App Store Connect's CSV file. */
  importCodes(code: string, csv: string, expiresAt: Timestamp, o?: CallOptions) {
    return this.post<Json>("/catalog/discounts/store_offers/import_codes", { code, csv, expires_at: expiresAt }, o, { retrySafe: true });
  }
}

class Discounts extends Resource {
  readonly storeOffers: StoreOffers;
  constructor(t: Transport) {
    super(t);
    this.storeOffers = new StoreOffers(t);
  }
  upsert(p: DiscountInput, o?: CallOptions) {
    return this.post<{ id: string; code: string }>("/catalog/discounts/upsert", { ...p }, o, { retrySafe: true });
  }
  archive(code: string, o?: CallOptions) {
    return this.post<Json>("/catalog/discounts/archive", { code }, o, { retrySafe: true });
  }
  list(o?: CallOptions) {
    return this.get<Json[]>("/console_catalog/discounts", undefined, o);
  }
}

export interface PriceMigration {
  uuid: string;
  from_price_uuid: string;
  to_price_uuid: string;
  mode: "notify" | "opt_in";
  effective_at: Timestamp;
  status: string;
  note: string;
  created_at: Timestamp;
  counts: Record<string, number>;
  /** Skipped subscriptions by reason: change_scheduled when the customer scheduled another plan. */
  skipped_reasons?: Record<string, number>;
}

class Prices extends Resource {
  /**
   * Moves the subscribers of one price to another (same currency and period, at least 30 days notice).
   * An increase needs mode "opt_in": without a yes the subscription ends with the paid period.
   */
  migrate(p: { from_price_uuid: string; to_price_uuid: string; effective_at: Timestamp; mode?: "notify" | "opt_in"; note?: string }, o?: CallOptions) {
    return this.post<{ id: string; mode: string; effective_at: Timestamp; subscriptions: Record<string, number>; stores?: Record<string, string>; skipped_reasons?: Record<string, number> }>(
      "/catalog/prices/migrate",
      { ...p },
      o,
      { retrySafe: true, idem: true },
    );
  }
  async migrations(o?: CallOptions) {
    const out = await this.get<{ migrations: PriceMigration[] }>("/catalog/prices/migrations", undefined, o);
    return out.migrations ?? [];
  }
  /** Stops a migration that has not run yet. Store migrations already handed to Google or Apple stay. */
  cancelMigration(migrationId: string, o?: CallOptions) {
    return this.post<Json>("/catalog/prices/migrations/cancel", { migration_uuid: migrationId }, o, { retrySafe: true });
  }
}

export class Catalog extends Resource {
  readonly prices: Prices;
  readonly products: Products;
  readonly entitlements: Entitlements;
  readonly offerings: Offerings;
  readonly discounts: Discounts;
  constructor(t: Transport) {
    super(t);
    this.prices = new Prices(t);
    this.products = new Products(t);
    this.entitlements = new Entitlements(t);
    this.offerings = new Offerings(t);
    this.discounts = new Discounts(t);
  }
  /** Links a Billstrato price to a product or price that already exists at a provider. */
  setMapping(p: { price_uuid: string; provider: Provider; external_product_id: string; external_price_id?: string }, o?: CallOptions) {
    return this.post<Json>("/catalog/mappings/set", { ...p }, o, { retrySafe: true });
  }
  /** Retries every failed mirror to the providers. */
  retrySync(o?: CallOptions) {
    return this.post<Json>("/catalog/sync/retry", {}, o, { retrySafe: true });
  }
  /** Products that exist at a provider and could be imported. */
  previewImport(provider: Provider, o?: CallOptions) {
    return this.get<Json>("/catalog/import/preview", { provider }, o);
  }
  import(provider: Provider, externalPriceIds: string[], o?: CallOptions) {
    return this.post<Json>("/catalog/import", { provider, external_price_ids: externalPriceIds }, o, { retrySafe: true });
  }
}

// --- Events and webhook endpoints -------------------------------------------------------------

export interface EndpointInput {
  url: string;
  endpoint_uuid?: string;
  description?: string;
  /** Empty or missing: every event. */
  event_types?: string[];
  enabled?: boolean;
}

export class Endpoints extends Resource {
  /** Creates or updates an endpoint. A new endpoint's signing `secret` is in this answer only. */
  upsert(p: EndpointInput, o?: CallOptions) {
    return this.post<{ id: string; secret?: string }>("/endpoints/upsert", { ...p }, o);
  }
  /** New secret; the old one keeps signing for 24 hours. */
  rotate(endpointId: string, o?: CallOptions) {
    return this.post<{ id: string; secret: string; previous_valid_until: Timestamp }>("/endpoints/rotate", { endpoint_uuid: endpointId }, o);
  }
  delete(endpointId: string, o?: CallOptions) {
    return this.post<Json>("/endpoints/delete", { endpoint_uuid: endpointId }, o, { retrySafe: true });
  }
  /** Sends a signed test event and reports the answer of your server. */
  test(endpointId: string, o?: CallOptions) {
    return this.post<Json>("/endpoints/test", { endpoint_uuid: endpointId }, o);
  }
  list(o?: CallOptions) {
    return this.get<Json[]>("/console_webhooks/endpoints", undefined, o);
  }
}

export class Events extends Resource {
  /** Every event type and Playground scenario, with descriptions. */
  types(o?: CallOptions) {
    return this.get<{ events: { type: string; description: string }[]; scenarios: { id: string; title: string; description: string; group: string }[]; signature_header: string; example: Json }>("/events/types", undefined, o);
  }
  /** Sends a stored event again, to one endpoint or all. */
  replay(eventId: string, opts: { endpointId?: string } = {}, o?: CallOptions) {
    return this.post<Json>("/events/replay", { event_uuid: eventId, endpoint_uuid: opts.endpointId }, o);
  }
  /** Processes a stored provider webhook again. */
  reprocess(inboundEventId: string, o?: CallOptions) {
    return this.post<Json>("/events/reprocess", { inbound_event_uuid: inboundEventId }, o);
  }
  /** Plays a scenario in the sandbox, e.g. "subscription_started", "renewal_failed". */
  simulate(scenario: string, opts: { appUserId?: string; productIdentifier?: string; provider?: Provider } = {}, o?: CallOptions) {
    return this.post<Json>("/events/simulate", { scenario, app_user_id: opts.appUserId, product_identifier: opts.productIdentifier, provider: opts.provider }, o);
  }
  list(params: ListParams & { eventType?: string; customerId?: string } = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_webhooks/events", { event_type: params.eventType, customer_uuid: params.customerId }, params.limit ?? 50, params.offset ?? 0, o);
  }
  listAll(params: { eventType?: string; customerId?: string } = {}) {
    return all<Json>(this.t, "/console_webhooks/events", { event_type: params.eventType, customer_uuid: params.customerId });
  }
  /** Provider webhooks as they arrived. */
  inbound(params: ListParams & { provider?: Provider; status?: string } = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_webhooks/inbound", { provider: params.provider, status: params.status }, params.limit ?? 50, params.offset ?? 0, o);
  }
}

// --- Project, providers, analytics, referrals, legal ------------------------------------------

export class ProjectInfo extends Resource {
  /** Project, environment and the preset of this key. Handy as a health check. */
  context(o?: CallOptions) {
    return this.get<ProjectContext>("/project/context", undefined, o);
  }
  setupStatus(o?: CallOptions) {
    return this.get<Json>("/console_setup/status", undefined, o);
  }
  /** Deletes every sandbox customer, event and booking of the project. Catalog and connections stay. confirm is the project's slug. */
  resetSandbox(confirm: string, o?: CallOptions) {
    return this.post<Record<string, number>>("/projects/sandbox/reset", { confirm }, o);
  }
}

export interface ImportJob {
  id: string;
  source: string;
  status: string;
  dry_run: boolean;
  send_events: boolean;
  position: number;
  total: number;
  counts: Record<string, number>;
  last_error: string;
  created_at: Timestamp;
  finished_at: Timestamp | null;
  /** Outcome per row (get only). */
  report?: Json[];
}

export class Imports {
  constructor(private readonly t: Transport) {}
  /**
   * Queues an import from revenuecat_csv, revenuecat_api, stripe, app_store, play_store or csv. Run with dry_run first.
   * ids are original transaction ids (app_store) or purchase tokens (play_store). api_key is the RevenueCat secret key,
   * sealed for the run only. Webhooks stay quiet unless send_events.
   */
  start(
    p: { source: "revenuecat_csv" | "revenuecat_api" | "stripe" | "app_store" | "play_store" | "csv"; dry_run?: boolean; send_events?: boolean; csv?: string; ids?: string[]; options?: Json; api_key?: string },
    o?: CallOptions,
  ) {
    return this.t.request<ImportJob>({ method: "POST", path: "/imports/start", body: { ...p }, options: o });
  }
  /** One job with its row report. */
  get(importId: string, o?: CallOptions) {
    return this.t.request<ImportJob>({ method: "GET", path: "/imports/get", query: { import_id: importId }, options: o });
  }
  /** Every job, newest first. */
  list(o?: CallOptions) {
    return this.t.request<ImportJob[]>({ method: "GET", path: "/imports/list", options: o });
  }
  /** Stops a running job. Rows done so far stay. */
  cancel(importId: string, o?: CallOptions) {
    return this.t.request<ImportJob>({ method: "POST", path: "/imports/cancel", body: { import_id: importId }, options: o, retrySafe: true });
  }
}

export class Health extends Resource {
  /** Database, Redis, worker and queue state. A "down" API answers 503 and this throws a BillstratoError. */
  ready(o?: CallOptions) {
    return this.get<{ status: "ok" | "degraded" | "down"; checks: Record<string, { status: string; value?: number; unit?: string; detail?: string }> }>("/health/ready", undefined, o);
  }
}

export class Providers extends Resource {
  /** Supported providers and what each can do. */
  catalog(o?: CallOptions) {
    return this.get<Json>("/providers/catalog", undefined, o);
  }
  /** Connected providers, without credentials. Connecting happens in the console only. */
  connected(o?: CallOptions) {
    return this.get<Json[]>("/console_setup/providers", undefined, o);
  }
  /** Checks the stored credentials; appId picks one app of a store connection. */
  verify(provider: Provider, opts: { appId?: string } = {}, o?: CallOptions) {
    return this.post<Json>("/providers/verify", { provider, app_id: opts.appId }, o, { retrySafe: true });
  }
  /**
   * Passes every App Store or Google Play notification on to a second https URL, unchanged and still signed —
   * for example to RevenueCat while you switch. Without url it is turned off.
   */
  setForwarding(provider: Provider, opts: { url?: string; appId?: string } = {}, o?: CallOptions) {
    return this.post<{ provider: string; app_id: string; forward_url: string }>("/providers/forwarding", { provider, url: opts.url, app_id: opts.appId }, o, { retrySafe: true });
  }
}

export class Analytics extends Resource {
  overview(days = 30, o?: CallOptions) {
    return this.get<Json>("/console_analytics/overview", { days }, o);
  }
  series(days = 30, o?: CallOptions) {
    return this.get<Json>("/console_analytics/series", { days }, o);
  }
  subscriptions(days = 30, o?: CallOptions) {
    return this.get<Json>("/console_analytics/subscriptions", { days }, o);
  }
  providers(days = 30, o?: CallOptions) {
    return this.get<Json>("/console_analytics/providers", { days }, o);
  }
  /** What buyers paid with: charges per payment method and currency. */
  paymentMethods(days = 30, o?: CallOptions) {
    return this.get<PaymentMethodRevenue[]>("/console_analytics/payment_methods", { days }, o);
  }
  /** The five products with the highest net revenue per currency. */
  topProducts(days = 30, o?: CallOptions) {
    return this.get<TopProduct[]>("/console_analytics/top_products", { days }, o);
  }
  /** The five customers with the highest net revenue per currency. It names people: the key needs to read payments. */
  topCustomers(days = 30, o?: CallOptions) {
    return this.get<TopCustomer[]>("/console_commerce/top_customers", { days }, o);
  }
  /** Revenue, MRR, churn, trial conversion and cohorts in the reporting currency (1 to 400 days). */
  report(days = 30, o?: CallOptions) {
    return this.get<Json>("/analytics/report", { days }, o);
  }
  /**
   * Transactions of a period (YYYY-MM-DD, at most a year) as csv or a DATEV Buchungsstapel (chart of accounts from the
   * project's bookkeeping settings). Write exportBytes(result) to disk: DATEV files are Latin-1.
   */
  exportBookings(p: { from: string; to: string; format?: "csv" | "datev" }, o?: CallOptions) {
    return this.get<BookingsExport>("/analytics/export", { from: p.from, to: p.to, format: p.format ?? "csv" }, o);
  }
  /** Tracked production revenue and Billstrato's fee per month. */
  usage(o?: CallOptions) {
    return this.get<Json>("/console_analytics/usage", undefined, o);
  }
}

export class Referrals extends Resource {
  /** The referral program and how many referrals were attributed and rewarded. */
  async program(o?: CallOptions) {
    const rows = await this.get<Json[]>("/console_legal/referral_program", undefined, o);
    return (Array.isArray(rows) ? rows[0] : rows) ?? null;
  }
  configure(p: { enabled: boolean; entitlement?: string; referrer_credits?: number; referee_credits?: number; referrer_days?: number; referee_days?: number; max_rewards_per_referrer?: number }, o?: CallOptions) {
    return this.post<Json>("/referrals/program", { ...p }, o, { retrySafe: true });
  }
  /** Attributes a customer to a code, or to the code inside a Google Play install referrer. */
  attribute(appUserId: string, opts: { referralCode?: string; installReferrer?: string }, o?: CallOptions) {
    return this.post<{ attributed: boolean; reason?: string } & Json>("/referrals/attribute", { app_user_id: appUserId, referral_code: opts.referralCode, install_referrer: opts.installReferrer }, o, { retrySafe: true });
  }
}

export class Legal extends Resource {
  /** Cancellation and withdrawal declarations from the hosted pages. */
  requests(params: ListParams & { status?: string } = {}, o?: CallOptions) {
    return page<Json>(this.t, "/console_legal/requests", { status: params.status }, params.limit ?? 50, params.offset ?? 0, o);
  }
  resolve(requestId: string, action: "execute" | "reject", opts: { note?: string } = {}, o?: CallOptions) {
    return this.post<Json>("/legal/resolve", { request_uuid: requestId, action, note: opts.note }, o, { retrySafe: true });
  }
}

/** Webhook helpers bound to nothing: the endpoint secret is per endpoint. */
export class Webhooks {
  verifySignature = verifySignature;
  constructEvent = constructEvent;
  sign = sign;
}

/**
 * The server client. Keep the secret key on your server.
 *
 * ```ts
 * import { Billstrato } from "@billstrato/sdk";
 * const billstrato = new Billstrato(process.env.BILLSTRATO_SECRET_KEY!);
 * if (await billstrato.customers.hasEntitlement(user.id, "pro")) ...
 * ```
 */
export interface BookingsExport {
  filename: string;
  content_type: string;
  /** "utf-8", or "latin1-bytes" for DATEV: each character of content is one byte. */
  encoding: string;
  content: string;
  rows: number;
  truncated: boolean;
}

/** The export file exactly as it belongs on disk. */
export function exportBytes(e: BookingsExport): Uint8Array {
  if (e.encoding !== "latin1-bytes") return new TextEncoder().encode(e.content);
  const out = new Uint8Array(e.content.length);
  for (let i = 0; i < e.content.length; i++) out[i] = e.content.charCodeAt(i) & 0xff;
  return out;
}

export class Billstrato {
  readonly imports: Imports;
  readonly health: Health;
  readonly customers: Customers;
  readonly checkout: CheckoutSessions;
  readonly subscriptions: Subscriptions;
  readonly orders: Orders;
  readonly transactions: Transactions;
  readonly refunds: Refunds;
  readonly catalog: Catalog;
  readonly endpoints: Endpoints;
  readonly events: Events;
  readonly project: ProjectInfo;
  readonly providers: Providers;
  readonly analytics: Analytics;
  readonly referrals: Referrals;
  readonly legal: Legal;
  readonly webhooks = new Webhooks();
  /** For routes this SDK does not wrap yet: `billstrato.request("GET", "/new/route", { query })`. */
  readonly request: <T = unknown>(method: "GET" | "POST", path: string, init?: { query?: Query; body?: Json; options?: CallOptions }) => Promise<T>;

  constructor(secretKey: string, options: BillstratoOptions = {}) {
    if (!secretKey || !/^sk_(test|live)_/.test(secretKey)) {
      throw new TypeError("Billstrato: pass a secret key (sk_test_... or sk_live_...). Publishable keys belong in @billstrato/sdk/client.");
    }
    const isBrowser = typeof (globalThis as { window?: unknown }).window !== "undefined" && typeof (globalThis as { document?: unknown }).document !== "undefined";
    if (isBrowser && !options.dangerouslyAllowBrowser) {
      throw new Error("Billstrato: the secret key must never reach a browser. Use BillstratoClient from @billstrato/sdk/client there.");
    }
    const t = new Transport(() => ({ Authorization: `Bearer ${secretKey}` }), options, serverUserAgent(options.appInfo));
    this.imports = new Imports(t);
    this.health = new Health(t);
    this.customers = new Customers(t);
    this.checkout = new CheckoutSessions(t);
    this.subscriptions = new Subscriptions(t);
    this.orders = new Orders(t);
    this.transactions = new Transactions(t);
    this.refunds = new Refunds(t);
    this.catalog = new Catalog(t);
    this.endpoints = new Endpoints(t);
    this.events = new Events(t);
    this.project = new ProjectInfo(t);
    this.providers = new Providers(t);
    this.analytics = new Analytics(t);
    this.referrals = new Referrals(t);
    this.legal = new Legal(t);
    this.request = (method, path, init = {}) => t.request({ method, path, query: init.query, body: init.body, options: init.options });
  }

  /** "sandbox" for sk_test_ keys, "production" for sk_live_ keys. */
  static environmentOf(secretKey: string): "sandbox" | "production" {
    return secretKey.startsWith("sk_live_") ? "production" : "sandbox";
  }
}

export type { VerifyOptions };

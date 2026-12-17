import { AuthenticationError, BillstratoError } from "./errors.js";
import { Transport, type CallOptions, type TransportOptions } from "./http.js";
import type {
  Checkout,
  CheckoutProvider,
  ClientCustomerInfo,
  Entitlement,
  ManageLink,
  PriceChange,
  Offering,
  Package,
  Paywall,
  Platform,
  PromotionalOfferSignature,
  ReferralAttribution,
  ResolvedDiscount,
} from "./types.js";

export * from "./types.js";
export * from "./errors.js";

type TokenSource = string | null | (() => string | null | Promise<string | null>);

export interface ClientOptions extends TransportOptions {
  /** pk_test_... or pk_live_... Safe to ship in a browser or app. */
  publishableKey: string;
  /**
   * The customer token your server created with `customers.createSession`, or a function that fetches a
   * fresh one. Called again once when Billstrato says the token expired.
   */
  customerToken?: TokenSource;
  /** How long customer info is served from memory. Default 60 000 ms. */
  cacheTtlMs?: number;
  /**
   * Where an anonymous customer's token is remembered between visits. Default: localStorage in browsers,
   * nothing elsewhere. Pass `null` to keep it in memory only.
   */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

export type CustomerListener = (info: ClientCustomerInfo) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * For browsers, hybrid apps and anything a customer holds. Uses the publishable key and one customer token;
 * it can only read and act for that one customer.
 *
 * ```ts
 * const billstrato = new BillstratoClient({ publishableKey: "pk_live_...", customerToken: () => fetch("/api/billstrato-token").then(r => r.text()) });
 * if (await billstrato.hasEntitlement("pro")) showPro();
 * ```
 */
export class BillstratoClient {
  private readonly t: Transport;
  private token: string | null = null;
  private readonly source?: TokenSource;
  private cache?: { at: number; info: ClientCustomerInfo };
  private inflight?: Promise<ClientCustomerInfo>;
  private readonly listeners = new Set<CustomerListener>();
  private readonly ttl: number;
  private readonly storage: ClientOptions["storage"];
  private readonly storageKey: string;

  constructor(private readonly opts: ClientOptions) {
    if (!opts.publishableKey || !/^pk_(test|live)_/.test(opts.publishableKey)) {
      throw new TypeError("BillstratoClient: pass a publishable key (pk_test_... or pk_live_...). Never a secret key.");
    }
    this.source = opts.customerToken;
    if (typeof opts.customerToken === "string") this.token = opts.customerToken;
    this.ttl = opts.cacheTtlMs ?? 60_000;
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    this.storage = opts.storage === undefined ? (ls ?? null) : opts.storage;
    this.storageKey = `billstrato.customer.${opts.publishableKey.slice(-8)}`;
    if (!this.token && !this.source) {
      try {
        this.token = this.storage?.getItem(this.storageKey) ?? null;
      } catch {
        this.token = null;
      }
    }
    this.t = new Transport(async () => {
      const h: Record<string, string> = { "X-Billstrato-Key": opts.publishableKey };
      const tok = await this.currentToken();
      if (tok) h["X-Billstrato-Customer"] = tok;
      return h;
    }, opts);
  }

  /** "sandbox" for pk_test_ keys, "production" for pk_live_ keys. */
  get environment(): "sandbox" | "production" {
    return this.opts.publishableKey.startsWith("pk_live_") ? "production" : "sandbox";
  }

  private async currentToken(): Promise<string | null> {
    if (this.token) return this.token;
    if (typeof this.source === "function") this.token = (await this.source()) ?? null;
    return this.token;
  }

  /** Replaces the customer, e.g. after your user signs in. Clears the cache and tells listeners on the next read. */
  setCustomerToken(token: string | null): void {
    this.token = token;
    this.cache = undefined;
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, query?: Record<string, string | undefined>, o?: CallOptions, retrySafe = true): Promise<T> {
    const run = () => this.t.request<T>({ method, path, body, query, options: o, retrySafe });
    try {
      return await run();
    } catch (e) {
      // An expired token: fetch a fresh one once, if we know how.
      if (e instanceof AuthenticationError && e.code === "invalid_customer_token" && typeof this.source === "function") {
        this.token = null;
        return run();
      }
      throw e;
    }
  }

  // --- Paywall ----------------------------------------------------------------------------------

  /** Offerings and prices to show. `platform` adds the store product ids for ios or android. */
  getPaywall(opts: { platform?: Platform; country?: string } = {}, o?: CallOptions): Promise<Paywall> {
    return this.call<Paywall>("GET", "/client/catalog", undefined, { platform: opts.platform, country: opts.country }, o);
  }

  /** One offering by identifier, or the default one. `null` if there is none. */
  async getOffering(identifier?: string, opts: { platform?: Platform; country?: string } = {}): Promise<Offering | null> {
    const p = await this.getPaywall(opts);
    return p.offerings.find((x) => (identifier ? x.identifier === identifier : x.is_default)) ?? p.offerings[0] ?? null;
  }

  // --- Customer ---------------------------------------------------------------------------------

  /** Creates an anonymous customer and remembers its token. Later, your server can alias it to the real account. */
  async signInAnonymously(opts: { locale?: string; country?: string } = {}): Promise<{ id: string; app_user_id: string }> {
    const r = await this.call<{ token: string; customer: { id: string; app_user_id: string } }>("POST", "/client/anonymous", { locale: opts.locale, country: opts.country }, undefined, undefined, false);
    this.token = r.token;
    this.cache = undefined;
    try {
      this.storage?.setItem(this.storageKey, r.token);
    } catch {
      /* private mode */
    }
    return r.customer;
  }

  /** Forgets the customer on this device (sign-out). */
  signOut(): void {
    this.token = null;
    this.cache = undefined;
    try {
      this.storage?.removeItem(this.storageKey);
    } catch {
      /* ignore */
    }
  }

  /** What the customer owns. Served from memory for `cacheTtlMs`; parallel calls share one request. */
  async getCustomer(opts: { forceRefresh?: boolean } = {}): Promise<ClientCustomerInfo> {
    if (!opts.forceRefresh && this.cache && Date.now() - this.cache.at < this.ttl) return this.cache.info;
    if (!this.inflight) {
      this.inflight = this.call<ClientCustomerInfo>("GET", "/client/customer")
        .then((info) => {
          this.remember(info);
          return info;
        })
        .finally(() => {
          this.inflight = undefined;
        });
    }
    return this.inflight;
  }

  private remember(info: ClientCustomerInfo) {
    const before = this.cache?.info;
    this.cache = { at: Date.now(), info };
    if (!before || JSON.stringify(before.entitlements) !== JSON.stringify(info.entitlements) || JSON.stringify(before.credits) !== JSON.stringify(info.credits)) {
      for (const l of this.listeners) {
        try {
          l(info);
        } catch {
          /* a listener must not break the others */
        }
      }
    }
  }

  /** Called whenever entitlements or credits change. Returns a function that unsubscribes. */
  onCustomerChange(listener: CustomerListener): () => void {
    this.listeners.add(listener);
    if (this.cache) listener(this.cache.info);
    return () => this.listeners.delete(listener);
  }

  /** The entitlement if it is active right now, otherwise null. */
  async entitlement(identifier: string, opts?: { forceRefresh?: boolean }): Promise<Entitlement | null> {
    const e = (await this.getCustomer(opts)).entitlements[identifier];
    return e?.active ? e : null;
  }

  /** The only check your app needs: `if (await billstrato.hasEntitlement("pro"))`. */
  async hasEntitlement(identifier: string, opts?: { forceRefresh?: boolean }): Promise<boolean> {
    return (await this.entitlement(identifier, opts)) !== null;
  }

  /**
   * Whether this customer may buy a package: false when its product requires an entitlement they do not hold,
   * e.g. a credit top-up for Pro only. Show the subscription instead. Check it before App Store and Google Play
   * purchases too, because the stores sell without asking; Billstrato's own checkout enforces it.
   */
  async canBuy(pkg: Package, opts?: { forceRefresh?: boolean }): Promise<boolean> {
    const required = pkg.product.requires_entitlement;
    return !required || this.hasEntitlement(required, opts);
  }

  /** Credit balance of a credit entitlement, 0 if none. */
  async credits(identifier: string, opts?: { forceRefresh?: boolean }): Promise<number> {
    return (await this.getCustomer(opts)).credits[identifier] ?? 0;
  }

  /**
   * Waits until an entitlement is active, e.g. on your success page after a checkout: the provider's
   * webhook may arrive a moment after the redirect. Resolves false after the timeout.
   */
  async waitForEntitlement(identifier: string, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<boolean> {
    const end = Date.now() + (opts.timeoutMs ?? 60_000);
    for (;;) {
      if (await this.hasEntitlement(identifier, { forceRefresh: true })) return true;
      if (Date.now() >= end) return false;
      await sleep(opts.intervalMs ?? 2000);
    }
  }

  /** Refreshes when the tab becomes visible again (the customer may have paid elsewhere). Returns a stop function. */
  refreshOnFocus(): () => void {
    const doc = (globalThis as { document?: Document }).document;
    if (!doc) return () => {};
    const on = () => {
      if (doc.visibilityState === "visible") void this.getCustomer({ forceRefresh: true }).catch(() => {});
    };
    doc.addEventListener("visibilitychange", on);
    return () => doc.removeEventListener("visibilitychange", on);
  }

  // --- Buying and managing ------------------------------------------------------------------------

  /**
   * Starts a hosted checkout for a catalog price and, in a browser, sends the customer to the provider's own
   * payment page. Pass `redirect: false` to get the URL only.
   */
  async startCheckout(
    p: { priceId: string; successUrl: string; cancelUrl: string; provider?: CheckoutProvider; quantity?: number; discountCode?: string; paymentMethods?: string[]; locale?: string; redirect?: boolean },
    o?: CallOptions,
  ): Promise<Checkout> {
    const co = await this.call<Checkout>(
      "POST",
      "/client/checkout",
      {
        provider: p.provider ?? "auto",
        price_uuid: p.priceId,
        success_url: p.successUrl,
        cancel_url: p.cancelUrl,
        quantity: p.quantity,
        discount_code: p.discountCode,
        payment_methods: p.paymentMethods,
        locale: p.locale,
      },
      undefined,
      o,
      false,
    );
    const loc = (globalThis as { location?: Location }).location;
    if (p.redirect !== false && loc) loc.assign(co.url);
    return co;
  }

  /**
   * The page where the customer manages their subscription at the provider that bills them. In a browser
   * it opens right away unless `open: false`.
   */
  async manageSubscription(opts: { subscriptionId?: string; returnUrl?: string; open?: boolean } = {}, o?: CallOptions): Promise<ManageLink> {
    const link = await this.call<ManageLink>("POST", "/client/subscriptions/manage_link", { subscription_uuid: opts.subscriptionId, return_url: opts.returnUrl }, undefined, o);
    const loc = (globalThis as { location?: Location }).location;
    if (opts.open !== false && loc) loc.assign(link.direct_url ?? link.url);
    return link;
  }

  /**
   * Cancels at period end where Billstrato can (Stripe, PayPal, Mollie). Store subscriptions answer with
   * `management_url`: send the customer there, only Apple and Google can cancel them.
   */
  async cancelSubscription(subscriptionId: string, o?: CallOptions): Promise<{ canceled: boolean; management_url?: string }> {
    const r = await this.call<{ canceled: boolean; management_url?: string }>("POST", "/client/subscriptions/cancel", { subscription_uuid: subscriptionId }, undefined, o);
    this.cache = undefined;
    return r;
  }

  /** What to do with a promotion code on this platform: a checkout discount, an Apple offer code or a Google offer. */
  resolveDiscount(code: string, platform: Platform, opts: { storeProductId?: string } = {}, o?: CallOptions): Promise<ResolvedDiscount> {
    return this.call<ResolvedDiscount>("POST", "/client/discounts/resolve", { code, platform, store_product_id: opts.storeProductId }, undefined, o);
  }

  /** Attributes the customer to a referral code, or to the raw Google Play install referrer string. */
  attributeReferral(opts: { code?: string; installReferrer?: string }, o?: CallOptions): Promise<ReferralAttribution> {
    return this.call<ReferralAttribution>("POST", "/client/referrals/attribute", { referral_code: opts.code, install_referrer: opts.installReferrer }, undefined, o);
  }

  // --- Store receipts (hybrid apps: Capacitor, React Native, Ionic) -------------------------------

  /** Unlocks a StoreKit 2 transaction (JWS) and returns the updated customer. */
  async syncAppStoreTransaction(signedTransaction: string, signedRenewalInfo?: string, o?: CallOptions): Promise<ClientCustomerInfo> {
    const info = await this.call<ClientCustomerInfo>("POST", "/client/receipts/app_store", { signed_transaction: signedTransaction, signed_renewal_info: signedRenewalInfo }, undefined, o);
    this.remember(info);
    return info;
  }

  /**
   * StoreKit 1 apps: unlocks everything in the base64 app receipt. Billstrato reads the transaction ids and asks Apple
   * for each one, so older app versions can switch without an update.
   */
  async syncAppStoreReceipt(appReceipt: string, o?: CallOptions): Promise<ClientCustomerInfo> {
    const info = await this.call<ClientCustomerInfo>("POST", "/client/receipts/app_store", { app_receipt: appReceipt }, undefined, o);
    this.remember(info);
    return info;
  }

  // --- Price changes ---------------------------------------------------------------------------

  /**
   * The price change behind a consent link (the token in consent_url of subscription.price_change_scheduled).
   * Show it in your own screen instead of the hosted page if you like.
   */
  getPriceChange(token: string, o?: CallOptions): Promise<PriceChange> {
    return this.call<PriceChange>("GET", "/public/price_change", undefined, { token }, o);
  }

  /** Accepts or declines an opt-in price increase. Declining ends the subscription with the paid period. */
  decidePriceChange(token: string, accept: boolean, o?: CallOptions): Promise<{ status: string; effective_at?: string }> {
    return this.call<{ status: string; effective_at?: string }>("POST", "/public/price_change/decide", { token, accept }, undefined, o);
  }

  /** Unlocks and acknowledges a Google Play purchase and returns the updated customer. */
  async syncPlayPurchase(purchaseToken: string, productId: string, kind: "subscription" | "one_time", o?: CallOptions): Promise<ClientCustomerInfo> {
    const info = await this.call<ClientCustomerInfo>("POST", "/client/receipts/play_store", { purchase_token: purchaseToken, product_id: productId, purchase_kind: kind }, undefined, o);
    this.remember(info);
    return info;
  }

  /** Signs an App Store promotional offer for StoreKit. Use `app_account_token` as the purchase's appAccountToken. */
  signPromotionalOffer(productId: string, offerId: string, o?: CallOptions): Promise<PromotionalOfferSignature> {
    return this.call<PromotionalOfferSignature>("POST", "/client/offers/app_store", { product_id: productId, offer_id: offerId }, undefined, o);
  }
}

export { BillstratoError };

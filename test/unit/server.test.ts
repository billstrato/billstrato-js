import { describe, expect, it } from "vitest";
import { Billstrato, ConnectionError, NotFoundError, PaymentRequiredError, RateLimitError, TimeoutError } from "../../src/index.js";
import { fakeFetch } from "./fake.js";

const KEY = "sk_test_abc";

describe("server client", () => {
  it("refuses publishable keys and browsers", () => {
    expect(() => new Billstrato("pk_test_x")).toThrow(/secret key/);
    const g = globalThis as Record<string, unknown>;
    g.window = {};
    g.document = {};
    try {
      expect(() => new Billstrato(KEY, { fetch: fakeFetch([]).fn })).toThrow(/never reach a browser/);
      expect(() => new Billstrato(KEY, { fetch: fakeFetch([]).fn, dangerouslyAllowBrowser: true })).not.toThrow();
    } finally {
      delete g.window;
      delete g.document;
    }
  });

  it("sends the key, unwraps result and encodes the query", async () => {
    const f = fakeFetch([{ body: { result: { customer: { app_user_id: "u 1" }, entitlements: {}, credits: {} } } }]);
    const b = new Billstrato(KEY, { fetch: f.fn, baseUrl: "https://api.example/api/v1/" });
    const info = await b.customers.info("u 1");
    expect(info.customer.app_user_id).toBe("u 1");
    expect(f.seen[0]!.url).toBe("https://api.example/api/v1/customers/info?app_user_id=u%201");
    expect(f.seen[0]!.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(f.seen[0]!.headers["User-Agent"]).toMatch(/^billstrato-node\/0\.1\.0/);
  });

  it("maps errors to classes with a clean code", async () => {
    const f = fakeFetch([{ status: 402, body: { error: "The balance is 50, 500 needed", error_code: "billstrato.insufficient_credits" }, headers: { "X-Request-Id": "req_1" } }]);
    const b = new Billstrato(KEY, { fetch: f.fn });
    const e = await b.customers.consumeCredits("u", "coins", 500, "k").catch((x) => x);
    expect(e).toBeInstanceOf(PaymentRequiredError);
    expect(e.code).toBe("insufficient_credits");
    expect(e.rawCode).toBe("billstrato.insufficient_credits");
    expect(e.status).toBe(402);
    expect(e.requestId).toBe("req_1");
    expect(f.seen[0]!.body).toEqual({ app_user_id: "u", entitlement: "coins", delta: -500, idempotency_key_body: "k" });
  });

  it("erase names the subscriptions it stopped", async () => {
    const f = fakeFetch([{ body: { result: { erased: true, customer_id: "c1", renewals_stopped: [{ id: "s1", provider: "stripe" }], still_renewing: [{ id: "s2", provider: "app_store" }] } } }]);
    const r = await new Billstrato(KEY, { fetch: f.fn }).customers.erase("u", { force: true });
    expect(r.erased).toBe(true);
    expect(r.renewals_stopped?.[0]?.id).toBe("s1");
    expect(r.still_renewing?.map((s) => s.provider)).toEqual(["app_store"]);
  });

  it("customer info carries the links to receipts and invoices", async () => {
    const links = { receipt_url: "https://pay.example/r", invoice_url: "https://pay.example/i", invoice_pdf: "" };
    const f = fakeFetch([{ body: { result: { customer: {}, entitlements: {}, credits: {}, transactions: [{ id: "t1", ...links }], receipts: [{ id: "t1", amount_minor: 999, ...links }] } } }]);
    const info = await new Billstrato(KEY, { fetch: f.fn }).customers.info("u");
    expect(info.transactions?.[0]?.receipt_url).toBe("https://pay.example/r");
    expect(info.receipts?.[0]?.invoice_url).toBe("https://pay.example/i");
  });

  it("hasEntitlement is false for unknown customers", async () => {
    const f = fakeFetch([{ status: 404, body: { error: "customer not found", error_code: "billstrato.customer_not_found" } }]);
    expect(await new Billstrato(KEY, { fetch: f.fn }).customers.hasEntitlement("nobody", "pro")).toBe(false);
    const g = fakeFetch([{ status: 404, body: { error_code: "billstrato.customer_not_found" } }]);
    await expect(new Billstrato(KEY, { fetch: g.fn }).customers.info("nobody")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("retries safe calls on 5xx and network errors with the same idempotency key", async () => {
    const f = fakeFetch([new TypeError("fetch failed"), { status: 502, body: {} }, { body: { result: { id: "co_1", url: "https://pay.example" } } }]);
    const b = new Billstrato(KEY, { fetch: f.fn, maxRetries: 2 });
    const co = await b.checkout.create({ appUserId: "u", items: [{ price_uuid: "p" }], successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" });
    expect(co.url).toBe("https://pay.example");
    expect(f.seen).toHaveLength(3);
    const keys = f.seen.map((s) => s.headers["Idempotency-Key"]);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it("vouches for a customer only when told to", async () => {
    const answer = { body: { result: { id: "co_1", url: "https://pay.example" } } };
    const f = fakeFetch([answer, answer]);
    const b = new Billstrato(KEY, { fetch: f.fn });
    const order = { appUserId: "u", items: [{ price_uuid: "p" }], successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" };
    await b.checkout.create({ ...order, eligibilityChecked: true });
    await b.checkout.create(order);
    expect(f.seen[0]!.body).toMatchObject({ eligibility_checked: true });
    expect(f.seen[1]!.body).not.toHaveProperty("eligibility_checked");
  });

  it("does not repeat calls that would do something twice", async () => {
    const f = fakeFetch([{ status: 500, body: { error: "boom" } }]);
    const b = new Billstrato(KEY, { fetch: f.fn, maxRetries: 3 });
    await expect(b.subscriptions.extend("sub", 7)).rejects.toThrow("boom");
    expect(f.seen).toHaveLength(1);
    const g = fakeFetch([new TypeError("fetch failed")]);
    await expect(new Billstrato(KEY, { fetch: g.fn, maxRetries: 3 }).subscriptions.extend("sub", 7)).rejects.toBeInstanceOf(ConnectionError);
    expect(g.seen).toHaveLength(1);
  });

  it("honours Retry-After on 429 and gives up with a RateLimitError", async () => {
    const f = fakeFetch([
      { status: 429, body: { error: "slow down", error_code: "rate_limited" }, headers: { "Retry-After": "0" } },
      { status: 429, body: { error: "slow down", error_code: "rate_limited" }, headers: { "Retry-After": "0" } },
    ]);
    const e = await new Billstrato(KEY, { fetch: f.fn, maxRetries: 1 }).events.simulate("subscription_started").catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect(e.retryAfter).toBe(0);
    expect(f.seen).toHaveLength(2);
  });

  it("times out", async () => {
    const slow = (_u: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const e = await new Billstrato(KEY, { fetch: slow, timeoutMs: 20, maxRetries: 0 }).project.context().catch((x) => x);
    expect(e).toBeInstanceOf(TimeoutError);
  });

  it("pages through list routes", async () => {
    const f = fakeFetch([{ body: [{ uuid: "1" }, { uuid: "2" }] }, { body: [{ uuid: "3" }] }]);
    const b = new Billstrato(KEY, { fetch: f.fn });
    const p = await b.customers.list({ limit: 2 });
    expect(p.next_offset).toBe(2);
    const rest = await b.customers.list({ limit: 2, offset: 2 });
    expect(rest.next_offset).toBeNull();
    expect(f.seen[1]!.url).toContain("entry_offset=2");
  });

  it("checks credit arguments before calling", () => {
    const b = new Billstrato(KEY, { fetch: fakeFetch([]).fn });
    expect(() => b.customers.adjustCredits("u", "coins", 0, "k")).toThrow(/non-zero/);
    expect(() => b.customers.adjustCredits("u", "coins", 1.5, "k")).toThrow(/integer/);
    expect(() => b.customers.adjustCredits("u", "coins", 1, "")).toThrow(/idempotency key/);
  });

  it("sends grant periods, comps and credit grants", async () => {
    const f = fakeFetch([
      { body: { result: { id: "g1", entitlement: "pro", starts_at: "2027-01-01T00:00:00Z", expires_at: "2027-02-01T00:00:00Z", status: "scheduled" } } },
      { body: { result: { id: "c1", product: "pro_monthly", price_id: null, status: "active" } } },
      { body: { result: { id: "cg1", entitlement: "coins", amount: 100, interval: "month", mode: "top_up", periods_booked: 1 } } },
      { body: { result: { id: "g1", entitlement: "pro", revoked: true } } },
      { body: { result: { customer: { id: "x", app_user_id: "u" }, grants: [{ id: "g2", source: "comp", comp_id: "c1", editable: false }], comps: [], credit_grants: [], expiring_credits: [] } } },
      { body: { result: { id: "cg1", mode: "add" } } },
      { body: { result: { entitlement: "coins", balance: 10, replayed: false } } },
    ]);
    const b = new Billstrato(KEY, { fetch: f.fn });
    const g = await b.customers.grant("u", "pro", { startsAt: new Date(Date.UTC(2027, 0, 1)), expiresAt: "2027-02-01T00:00:00Z" });
    expect(g.status).toBe("scheduled");
    expect(f.seen[0]!.body).toEqual({ app_user_id: "u", entitlement: "pro", starts_at: "2027-01-01T00:00:00.000Z", expires_at: "2027-02-01T00:00:00Z" });
    expect(f.seen[0]!.headers["Idempotency-Key"]).toBeTruthy();
    await b.customers.createComp("u", { product: "pro_monthly" }, { idempotencyKey: "comp-1" });
    expect(f.seen[1]!.url).toMatch(/\/customers\/comps\/create$/);
    expect(f.seen[1]!.headers["Idempotency-Key"]).toBe("comp-1");
    expect(f.seen[1]!.body).toEqual({ app_user_id: "u", product: "pro_monthly" });
    await b.customers.createCreditGrant("u", "coins", 100, { interval: "month", mode: "top_up", expiresAfter: "period" });
    expect(f.seen[2]!.body).toEqual({ app_user_id: "u", entitlement: "coins", amount: 100, interval: "month", mode: "top_up", expires_after: "period" });
    expect(f.seen[2]!.headers["Idempotency-Key"]).toBeTruthy();
    expect((await b.customers.revokeGrant("g1")).revoked).toBe(true);
    expect(f.seen[3]!.body).toEqual({ grant_uuid: "g1" });
    const given = await b.customers.grants("u");
    expect(given.grants[0]!.comp_id).toBe("c1");
    expect(f.seen[4]!.url).toMatch(/\/customers\/grants\?app_user_id=u$/);
    await b.customers.updateCreditGrant("cg1", { mode: "add", untilRevoked: true, expiresAfter: "none" });
    expect(f.seen[5]!.body).toEqual({ credit_grant_uuid: "cg1", mode: "add", until_revoked: true, expires_after: "none" });
    await b.customers.addCredits("u", "coins", 10, "bonus-1", { expiresAt: "2027-03-01T00:00:00Z" });
    expect(f.seen[6]!.body).toEqual({ app_user_id: "u", entitlement: "coins", delta: 10, idempotency_key_body: "bonus-1", expires_at: "2027-03-01T00:00:00Z" });
  });
});

describe("bookings export", () => {
  it("writes DATEV files as Latin-1 bytes", async () => {
    const { exportBytes } = await import("../../src/server.js");
    expect(Array.from(exportBytes({ filename: "x", content_type: "", encoding: "latin1-bytes", content: "Umsätze", rows: 1, truncated: false }))).toEqual(
      Array.from(Buffer.from("Umsätze", "latin1")),
    );
  });
});

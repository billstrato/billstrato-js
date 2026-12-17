import { describe, expect, it } from "vitest";
import { BillstratoClient } from "../../src/client.js";
import { fakeFetch } from "./fake.js";

const customer = (active: boolean, coins = 0) => ({
  body: { result: {
    customer: { id: "c", app_user_id: "u" },
    entitlements: active ? { pro: { identifier: "pro", active: true, source: "subscription", since: "2026-01-01T00:00:00Z", expires_at: null } } : {},
    credits: { coins },
    subscriptions: [],
    orders: [],
    generated_at: "2026-01-01T00:00:00Z",
  } },
});

describe("browser client", () => {
  it("refuses secret keys", () => {
    expect(() => new BillstratoClient({ publishableKey: "sk_test_x" })).toThrow(/publishable key/);
  });

  it("sends both headers, caches and shares one request", async () => {
    const f = fakeFetch([customer(true, 5)]);
    const c = new BillstratoClient({ publishableKey: "pk_test_x", customerToken: "cst_1", fetch: f.fn, storage: null });
    const [a, b] = await Promise.all([c.hasEntitlement("pro"), c.credits("coins")]);
    expect(a).toBe(true);
    expect(b).toBe(5);
    expect(await c.hasEntitlement("team")).toBe(false);
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0]!.headers["X-Billstrato-Key"]).toBe("pk_test_x");
    expect(f.seen[0]!.headers["X-Billstrato-Customer"]).toBe("cst_1");
  });

  it("knows which products this customer may buy", async () => {
    const pkg = (requires?: string) => ({ identifier: "topup", price_id: "p", amount_minor: 499, currency: "EUR", product: { id: "x", identifier: "coins_500", name: "500 coins", description: "", image_url: "", kind: "consumable" as const, requires_entitlement: requires }, store_ids: null });
    const client = (active: boolean) => {
      const f = fakeFetch([customer(active)]);
      return { f, c: new BillstratoClient({ publishableKey: "pk_test_x", customerToken: "cst_1", fetch: f.fn, storage: null }) };
    };
    const free = client(false);
    expect(await free.c.canBuy(pkg(""))).toBe(true);
    expect(await free.c.canBuy(pkg())).toBe(true); // an API without the field
    expect(free.f.seen).toHaveLength(0);
    expect(await free.c.canBuy(pkg("pro"))).toBe(false);
    expect(await client(true).c.canBuy(pkg("pro"))).toBe(true);
  });

  it("tells listeners about changes only", async () => {
    const f = fakeFetch([customer(false), customer(false), customer(true)]);
    const c = new BillstratoClient({ publishableKey: "pk_test_x", customerToken: "cst_1", fetch: f.fn, storage: null });
    const seen: boolean[] = [];
    c.onCustomerChange((i) => seen.push(Boolean(i.entitlements.pro?.active)));
    await c.getCustomer();
    await c.getCustomer({ forceRefresh: true });
    await c.getCustomer({ forceRefresh: true });
    expect(seen).toEqual([false, true]);
  });

  it("fetches a fresh token once when the old one expired", async () => {
    const f = fakeFetch([{ status: 401, body: { error: "expired", error_code: "billstrato.invalid_customer_token" } }, customer(true)]);
    let n = 0;
    const c = new BillstratoClient({ publishableKey: "pk_test_x", customerToken: async () => `cst_${++n}`, fetch: f.fn, storage: null });
    expect(await c.hasEntitlement("pro")).toBe(true);
    expect(f.seen.map((s) => s.headers["X-Billstrato-Customer"])).toEqual(["cst_1", "cst_2"]);
  });

  it("remembers an anonymous customer in storage", async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const f = fakeFetch([{ body: { result: { token: "cst_anon", customer: { id: "c", app_user_id: "$anon:1" } } } }, customer(false)]);
    const c = new BillstratoClient({ publishableKey: "pk_test_abcdefgh", fetch: f.fn, storage });
    await c.signInAnonymously();
    expect([...store.values()]).toEqual(["cst_anon"]);
    const again = new BillstratoClient({ publishableKey: "pk_test_abcdefgh", fetch: f.fn, storage });
    await again.getCustomer();
    expect(f.seen[1]!.headers["X-Billstrato-Customer"]).toBe("cst_anon");
    again.signOut();
    expect(store.size).toBe(0);
  });

  it("waits for an entitlement after a checkout", async () => {
    const f = fakeFetch([customer(false), customer(false), customer(true)]);
    const c = new BillstratoClient({ publishableKey: "pk_test_x", customerToken: "t", fetch: f.fn, storage: null });
    expect(await c.waitForEntitlement("pro", { intervalMs: 1, timeoutMs: 1000 })).toBe(true);
    expect(f.seen).toHaveLength(3);
  });

  it("returns the checkout without redirecting outside a browser", async () => {
    const f = fakeFetch([{ body: { result: { id: "co", url: "https://checkout.stripe.com/x", provider: "stripe" } } }]);
    const c = new BillstratoClient({ publishableKey: "pk_test_x", customerToken: "t", fetch: f.fn, storage: null });
    const co = await c.startCheckout({ priceId: "p", successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" });
    expect(co.url).toContain("stripe");
    expect(f.seen[0]!.body).toMatchObject({ provider: "auto", price_uuid: "p" });
  });
});

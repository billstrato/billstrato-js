/**
 * Runs against a real Billstrato API (sandbox). Create a project and keys first:
 *
 *   python ../scripts/setup_test_project.py > ../.test-env.json
 *   BILLSTRATO_TEST_ENV=../.test-env.json npm run test:integration
 *
 * Or set BILLSTRATO_API, BILLSTRATO_SECRET_KEY and BILLSTRATO_PUBLISHABLE_KEY. Skipped without them.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { Billstrato, NotFoundError, PaymentRequiredError, constructEvent } from "../../src/index.js";
import { BillstratoClient } from "../../src/client.js";

const env: { api?: string; secret_key?: string; publishable_key?: string } = process.env.BILLSTRATO_TEST_ENV
  ? JSON.parse(readFileSync(process.env.BILLSTRATO_TEST_ENV, "utf8"))
  : { api: process.env.BILLSTRATO_API, secret_key: process.env.BILLSTRATO_SECRET_KEY, publishable_key: process.env.BILLSTRATO_PUBLISHABLE_KEY };
const ready = Boolean(env.api && env.secret_key && env.publishable_key);
const run = Math.random().toString(36).slice(2, 8);

/** A fresh grant can take a few milliseconds to count: the API and the database clocks differ slightly. */
async function eventually(check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

describe.skipIf(!ready)("against a real API", () => {
  const billstrato = new Billstrato(env.secret_key ?? "sk_test_x", { baseUrl: env.api });
  const user = `sdk_ts_${run}`;
  let priceId = "";

  it("knows its project", async () => {
    const ctx = await billstrato.project.context();
    expect(ctx.environment).toBe("sandbox");
    expect(ctx.key_preset).toBe("full");
  });

  it("sends a catalog declaratively", async () => {
    await billstrato.catalog.entitlements.upsert({ identifier: "pro", display_name: "Pro" });
    await billstrato.catalog.entitlements.upsert({ identifier: "coins", display_name: "Coins", kind: "credits" });
    const product = await billstrato.catalog.products.upsert({
      identifier: "pro_monthly",
      name: "Pro",
      kind: "subscription",
      entitlements: [{ identifier: "pro" }, { identifier: "coins", credits: 100, credit_policy: "reset" }],
      prices: [{ currency: "EUR", amount_minor: 999, interval: "month" }],
    });
    priceId = product.prices[0]!.id;
    const again = await billstrato.catalog.products.upsert({ identifier: "pro_monthly", name: "Pro", kind: "subscription", prices: [{ currency: "EUR", amount_minor: 999, interval: "month" }] });
    expect(again.prices[0]!.id).toBe(priceId);
    await billstrato.catalog.offerings.upsert({ identifier: "default", name: "Default", is_default: true, packages: [{ identifier: "monthly", price_uuid: priceId }] });
  });

  it("answers the one question: does the customer have pro?", async () => {
    expect(await billstrato.customers.hasEntitlement(user, "pro")).toBe(false);
    await expect(billstrato.customers.info(user)).rejects.toBeInstanceOf(NotFoundError);
    await billstrato.customers.upsert(user, { email: `${user}@example.com`, country: "DE" });
    await billstrato.customers.grant(user, "pro", { days: 3, note: "sdk test" });
    expect(await eventually(() => billstrato.customers.hasEntitlement(user, "pro"))).toBe(true);
  });

  it("books credits once per key and never below zero", async () => {
    const a = await billstrato.customers.addCredits(user, "coins", 50, `bonus-${run}`);
    const b = await billstrato.customers.addCredits(user, "coins", 50, `bonus-${run}`);
    expect(a.balance).toBe(50);
    expect(b.replayed).toBe(true);
    expect(b.balance).toBe(50);
    expect((await billstrato.customers.consumeCredits(user, "coins", 20, `render-${run}`)).balance).toBe(30);
    const e = await billstrato.customers.consumeCredits(user, "coins", 500, `huge-${run}`).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentRequiredError);
    expect(e.code).toBe("insufficient_credits");
  });

  it("plays a purchase and lists it", async () => {
    const buyer = `${user}_buyer`;
    await billstrato.events.simulate("subscription_started", { appUserId: buyer, productIdentifier: "pro_monthly" });
    expect(await eventually(() => billstrato.customers.hasEntitlement(buyer, "pro"))).toBe(true);
    const info = await billstrato.customers.info(buyer);
    expect(info.subscriptions[0]?.status).toBe("active");
    expect(info.credits.coins).toBe(100);
    const link = await billstrato.subscriptions.manageLink(buyer, { returnUrl: "https://app.example/account" });
    expect(link.url).toContain("/p/manage/");
    const page = await billstrato.customers.list({ search: buyer, limit: 5 });
    expect(page.data.map((c) => c.app_user_id)).toContain(buyer);
    expect((await billstrato.customers.count()).total).toBeGreaterThan(0);
  });

  it("gives the browser a token and the browser sees the same", async () => {
    const session = await billstrato.customers.createSession(user, { ttlMinutes: 5 });
    const client = new BillstratoClient({ publishableKey: env.publishable_key!, customerToken: session.token, baseUrl: env.api, storage: null });
    expect(await client.hasEntitlement("pro")).toBe(true);
    expect(await client.credits("coins")).toBe(30);
    const offering = await client.getOffering();
    expect(offering?.packages[0]?.price_id).toBe(priceId);
    const attribution = await client.attributeReferral({ installReferrer: "utm_source=google-play&utm_medium=organic" });
    expect(attribution.attributed).toBe(false);
    const e = await client.startCheckout({ priceId, successUrl: "https://app.example/ok", cancelUrl: "https://app.example/no" }).catch((x) => x);
    expect(e.code).toBe("no_provider"); // no provider connected in this test project
  });

  it("sells a top-up to Pro customers only", async () => {
    const pack = { identifier: "coins_pro_only", name: "500 coins", kind: "consumable" as const };
    const product = await billstrato.catalog.products.upsert({ ...pack, entitlements: [{ identifier: "coins", credits: 500 }], prices: [{ currency: "EUR", amount_minor: 499 }], requires_entitlement: "pro" });
    expect(product.requires_entitlement).toBe("pro");
    expect((await billstrato.catalog.products.upsert(pack)).requires_entitlement).toBe("pro"); // omitted keeps the rule
    await billstrato.catalog.offerings.upsert({ identifier: "topup", name: "Top-up", packages: [{ identifier: "coins", price_uuid: product.prices[0]!.id }] });
    const as = async (id: string) => new BillstratoClient({ publishableKey: env.publishable_key!, customerToken: (await billstrato.customers.createSession(id)).token, baseUrl: env.api, storage: null });
    const buy = (c: BillstratoClient) => c.startCheckout({ priceId: product.prices[0]!.id, successUrl: "https://app.example/ok", cancelUrl: "https://app.example/no" }).catch((x) => x);

    const free = await as(`free-${Date.now()}`);
    const pkg = (await free.getOffering("topup"))!.packages[0]!;
    expect(pkg.product.requires_entitlement).toBe("pro");
    expect(await free.canBuy(pkg)).toBe(false);
    expect((await buy(free)).code).toBe("entitlement_required_to_buy");

    const pro = await as(user);
    expect(await pro.canBuy(pkg)).toBe(true);
    expect((await buy(pro)).code).toBe("no_provider"); // past the rule, only the provider is missing here
    expect((await billstrato.catalog.products.upsert({ ...pack, requires_entitlement: "" })).requires_entitlement).toBe("");
  });

  it("lets a plan refill its credits without taking bought ones", async () => {
    const id = `refill-${Date.now()}`;
    const coins = async () => (await billstrato.customers.info(id)).credits.coins;
    await billstrato.catalog.products.upsert({ identifier: "coin_plan", name: "Coin plan", kind: "subscription", entitlements: [{ identifier: "coins", credits: 100, credit_policy: "reset_plan" }], prices: [{ currency: "EUR", amount_minor: 999, interval: "month" }] });
    await billstrato.events.simulate("subscription_started", { appUserId: id, productIdentifier: "coin_plan" });
    await billstrato.customers.addCredits(id, "coins", 500, `topup-${id}`);
    await billstrato.customers.consumeCredits(id, "coins", 50, `use-${id}`);
    expect(await coins()).toBe(550);
    await billstrato.events.simulate("renewal", { appUserId: id });
    expect(await coins()).toBe(600);
  });

  it("reads what sells best", async () => {
    for (const rows of [await billstrato.analytics.paymentMethods(), await billstrato.analytics.topProducts(), await billstrato.analytics.topCustomers()]) {
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]!.amount_minor).toBeGreaterThan(0);
      expect(rows[0]!.currency).toBe("EUR");
    }
    expect((await billstrato.analytics.topCustomers())[0]!.app_user_id).toBeTruthy();
  });

  it("creates an anonymous customer from the app", async () => {
    const client = new BillstratoClient({ publishableKey: env.publishable_key!, baseUrl: env.api, storage: null });
    const c = await client.signInAnonymously({ locale: "de" });
    expect(c.app_user_id).toMatch(/^\$anon:/);
    expect(await client.hasEntitlement("pro")).toBe(false);
  });

  it("delivers a signed test event that constructEvent accepts", async () => {
    const got: { body: string; signature: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ body, signature: String(req.headers["billstrato-signature"]) });
        res.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const ep = await billstrato.endpoints.upsert({ url: `http://127.0.0.1:${port}/hooks`, description: "sdk test" });
      expect(ep.secret).toBeTruthy();
      await billstrato.endpoints.test(ep.id);
      for (let i = 0; i < 50 && got.length === 0; i++) await new Promise((r) => setTimeout(r, 200));
      expect(got.length).toBeGreaterThan(0);
      const event = await constructEvent(got[0]!.body, got[0]!.signature, ep.secret!);
      expect(event.id).toBeTruthy();
      await billstrato.endpoints.delete(ep.id);
    } finally {
      server.close();
    }
  });

  it("lists event types and erases a customer", async () => {
    const types = await billstrato.events.types();
    expect(types.events.map((e) => e.type)).toContain("customer.entitlements_changed");
    await billstrato.customers.erase(`${user}_buyer`, { force: true });
  });
});

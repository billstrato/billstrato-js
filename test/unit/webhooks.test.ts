import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SignatureVerificationError, constructEvent, sign, verifySignature } from "../../src/webhooks.js";

const body = JSON.stringify({ id: "ev_1", type: "customer.entitlements_changed", data: { customer: { id: "c", app_user_id: "u" }, active: ["pro"], granted: ["pro"], revoked: [] } });
const secret = "whsec_test";
const now = 1_795_000_000;

describe("webhooks", () => {
  it("signs exactly like the server (HMAC-SHA256 over t.body, hex)", async () => {
    const want = createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");
    expect(await sign(body, secret, now)).toBe(`t=${now},v1=${want}`);
  });

  it("verifies and parses, with typed narrowing", async () => {
    const header = await sign(body, secret, now);
    const event = await constructEvent(body, header, secret, { now });
    expect(event.type).toBe("customer.entitlements_changed");
    if (event.type === "customer.entitlements_changed") expect(event.data.active).toEqual(["pro"]);
  });

  it("accepts bytes and either secret during a rotation", async () => {
    const header = (await sign(body, "old", now)) + "," + (await sign(body, "new", now)).split(",")[1];
    await expect(verifySignature(new TextEncoder().encode(body), header, ["new"], { now })).resolves.toBeUndefined();
    await expect(verifySignature(body, header, ["other", "old"], { now })).resolves.toBeUndefined();
  });

  it("rejects a changed body, a wrong secret, an old timestamp and a missing header", async () => {
    const header = await sign(body, secret, now);
    const codes = await Promise.all([
      verifySignature(body + " ", header, secret, { now }).catch((e) => e.code),
      verifySignature(body, header, "nope", { now }).catch((e) => e.code),
      verifySignature(body, header, secret, { now: now + 301 }).catch((e) => e.code),
      verifySignature(body, null, secret, { now }).catch((e) => e.code),
      verifySignature(body, "garbage", secret, { now }).catch((e) => e.code),
    ]);
    expect(codes).toEqual(["signature_mismatch", "signature_mismatch", "signature_expired", "signature_missing", "signature_malformed"]);
    await expect(verifySignature(body, header, "nope", { now })).rejects.toBeInstanceOf(SignatureVerificationError);
  });
});

describe("new event shapes", () => {
  it("narrows price change, product change and SCA events", async () => {
    const cases = [
      { type: "subscription.price_change_scheduled", data: { mode: "opt_in", consent_url: "https://x", new_price: { id: "b", amount_minor: 1299, currency: "EUR" } } },
      { type: "product.entitlements_changed", data: { product: { id: "p", identifier: "pro" }, existing_owners: { policy: "keep", subscribers: 3 } } },
      { type: "subscription.action_required", data: { hosted_invoice_url: "https://pay", amount_minor: 999, currency: "EUR" } },
      { type: "credits.expired", data: { customer: { id: "c", app_user_id: "u" }, entitlement: "coins", delta: -5, balance: 10, reason: "expired", lot_id: "l1" } },
    ];
    for (const c of cases) {
      const raw = JSON.stringify({ id: "e", ...c });
      const ev = await constructEvent(raw, await sign(raw, secret, now), secret, { now });
      switch (ev.type) {
        case "subscription.price_change_scheduled":
          expect(ev.data.consent_url).toBe("https://x");
          expect(ev.data.new_price.amount_minor).toBe(1299);
          break;
        case "product.entitlements_changed":
          expect(ev.data.product.identifier).toBe("pro");
          expect(ev.data.existing_owners.policy).toBe("keep");
          break;
        case "subscription.action_required":
          expect(ev.data.hosted_invoice_url).toBe("https://pay");
          break;
        case "credits.expired":
          expect(ev.data.lot_id).toBe("l1");
          expect(ev.data.delta).toBe(-5);
          break;
        default:
          throw new Error("unexpected " + ev.type);
      }
    }
  });
});

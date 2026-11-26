import { SignatureVerificationError } from "./errors.js";
import type { BillstratoEvent } from "./events.js";

export type { BillstratoEvent, UnknownEvent, EventType, EventData, SubscriptionSnapshot, TransactionSnapshot } from "./events.js";
export { EVENT_TYPES } from "./events.js";
export { SignatureVerificationError } from "./errors.js";

/** The header Billstrato signs every delivery with: `t=<unix seconds>,v1=<hex>[,v1=<hex>]`. */
export const SIGNATURE_HEADER = "billstrato-signature";
/** The id of the event, also in the body. */
export const EVENT_ID_HEADER = "billstrato-event-id";

export interface VerifyOptions {
  /** Seconds a signature stays valid. Default 300. */
  toleranceSeconds?: number;
  /** For tests: the current time in seconds. */
  now?: number;
}

const encoder = new TextEncoder();

async function subtle(): Promise<SubtleCrypto> {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.subtle) return c.subtle;
  // Node 18 without the global: the same API under node:crypto.
  const mod = (await import(/* webpackIgnore: true */ "node:crypto" as string)) as { webcrypto: Crypto };
  return mod.webcrypto.subtle;
}

function toBytes(body: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof body === "string") return encoder.encode(body);
  return body instanceof Uint8Array ? body : new Uint8Array(body);
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Computes the signature Billstrato would send. Useful for tests of your own handler. */
export async function sign(body: string | Uint8Array | ArrayBuffer, secret: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  const s = await subtle();
  const key = await s.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const raw = toBytes(body);
  const msg = new Uint8Array(String(timestamp).length + 1 + raw.length);
  msg.set(encoder.encode(`${timestamp}.`));
  msg.set(raw, String(timestamp).length + 1);
  return `t=${timestamp},v1=${hex(await s.sign("HMAC", key, msg))}`;
}

/**
 * Checks the signature of a delivery. Throws SignatureVerificationError when it does not match or is older
 * than five minutes. Pass the raw body exactly as received, before any JSON parser touched it.
 */
export async function verifySignature(body: string | Uint8Array | ArrayBuffer, header: string | null | undefined, secret: string | string[], opts: VerifyOptions = {}): Promise<void> {
  if (!header) throw new SignatureVerificationError("The Billstrato-Signature header is missing", { status: 400, code: "signature_missing" });
  let t: number | undefined;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = Number(v);
    else if (k === "v1") sigs.push(v.toLowerCase());
  }
  if (t === undefined || !Number.isFinite(t) || sigs.length === 0) {
    throw new SignatureVerificationError("The Billstrato-Signature header is malformed", { status: 400, code: "signature_malformed" });
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? 300)) {
    throw new SignatureVerificationError("The signature is too old. Check the server clock, or this is a replay.", { status: 400, code: "signature_expired" });
  }
  for (const s of Array.isArray(secret) ? secret : [secret]) {
    const want = (await sign(body, s, t)).split("v1=")[1] ?? "";
    if (sigs.some((g) => constantTimeEqual(g, want))) return;
  }
  throw new SignatureVerificationError("The signature does not match. Check the endpoint secret.", { status: 400, code: "signature_mismatch" });
}

/**
 * Verifies and parses a delivery in one step.
 *
 * ```ts
 * const event = await constructEvent(await req.text(), req.headers.get("billstrato-signature"), process.env.BILLSTRATO_WEBHOOK_SECRET!);
 * if (event.type === "customer.entitlements_changed") await unlock(event.data.customer.app_user_id, event.data.active);
 * ```
 *
 * During a secret rotation, pass both secrets as an array. Newer API versions may send event types this SDK
 * does not list yet: keep a `default` branch.
 */
export async function constructEvent(body: string | Uint8Array | ArrayBuffer, header: string | null | undefined, secret: string | string[], opts?: VerifyOptions): Promise<BillstratoEvent> {
  await verifySignature(body, header, secret, opts);
  const text = typeof body === "string" ? body : new TextDecoder().decode(toBytes(body));
  return JSON.parse(text) as BillstratoEvent;
}

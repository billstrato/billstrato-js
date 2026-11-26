import { BillstratoError, ConnectionError, TimeoutError, errorFromResponse } from "./errors.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "https://api.billstrato.com/api/v1";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface TransportOptions {
  /** Defaults to https://api.billstrato.com/api/v1. */
  baseUrl?: string;
  /** Per-attempt timeout in milliseconds. Default 30 000. */
  timeoutMs?: number;
  /** Retries after the first attempt for calls that are safe to repeat. Default 2. */
  maxRetries?: number;
  /** Your own fetch, e.g. for proxies or tests. Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Appended to the User-Agent (server) so we can help you faster, e.g. "my-app/1.4". */
  appInfo?: string;
}

/** Options every single call accepts. */
export interface CallOptions {
  /** Your own idempotency key. Otherwise the SDK makes one per call and reuses it for its retries. */
  idempotencyKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

interface Call {
  method: "GET" | "POST";
  path: string;
  query?: Query;
  body?: unknown;
  /** The route honours the Idempotency-Key header. */
  idempotencyHeader?: boolean;
  /** Repeating the call cannot do harm (reads, declarative upserts, keyed bookings). */
  retrySafe?: boolean;
  options?: CallOptions;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });

export function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Old runtimes: good enough for an idempotency key, never used for security.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function retryAfterSeconds(h: string | null): number | undefined {
  if (!h) return undefined;
  const n = Number(h);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(h);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000);
}

/** Exponential backoff with full jitter: 0.5 s, 1 s, 2 s ... capped at 8 s. */
export function backoffMs(attempt: number): number {
  const cap = Math.min(8000, 500 * 2 ** attempt);
  return cap / 2 + Math.random() * (cap / 2);
}

/** Talks to the Billstrato API: JSON in, `result` out, typed errors, retries. */
export class Transport {
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: FetchLike;

  constructor(
    private readonly headers: () => Record<string, string> | Promise<Record<string, string>>,
    opts: TransportOptions = {},
    private readonly userAgent?: string,
  ) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 2;
    const f = opts.fetch ?? (globalThis.fetch ? (globalThis.fetch.bind(globalThis) as FetchLike) : undefined);
    if (!f) throw new Error("Billstrato: no fetch available. Use Node 18+, or pass { fetch } in the options.");
    this.fetchFn = f;
  }

  url(path: string, query?: Query): string {
    const u = this.baseUrl + path;
    if (!query) return u;
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    return qs ? `${u}?${qs}` : u;
  }

  async request<T>(call: Call): Promise<T> {
    const o = call.options ?? {};
    const retries = o.maxRetries ?? this.maxRetries;
    const idem = call.idempotencyHeader || o.idempotencyKey ? (o.idempotencyKey ?? randomId()) : undefined;
    const safe = call.method === "GET" || call.retrySafe === true || idem !== undefined;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      const ctl = new AbortController();
      const onAbort = () => ctl.abort(o.signal?.reason);
      o.signal?.addEventListener("abort", onAbort);
      const timer = setTimeout(() => ctl.abort(new TimeoutError("Billstrato did not answer in time", { status: 0, code: "timeout" })), o.timeoutMs ?? this.timeoutMs);
      try {
        const h: Record<string, string> = { Accept: "application/json", ...(await this.headers()) };
        if (this.userAgent) h["User-Agent"] = this.userAgent;
        if (call.body !== undefined) h["Content-Type"] = "application/json";
        if (idem) h["Idempotency-Key"] = idem;
        res = await this.fetchFn(this.url(call.path, call.query), {
          method: call.method,
          headers: h,
          body: call.body === undefined ? undefined : JSON.stringify(call.body),
          signal: ctl.signal,
        });
      } catch (e) {
        if (o.signal?.aborted) throw o.signal.reason ?? e;
        const reason = ctl.signal.aborted ? ctl.signal.reason : e;
        const err =
          reason instanceof BillstratoError
            ? reason
            : new ConnectionError(`Could not reach Billstrato: ${(e as Error)?.message ?? e}`, { status: 0, code: "connection_error", cause: e });
        if (safe && attempt < retries) {
          await sleep(backoffMs(attempt), o.signal);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
      }
      const text = await res.text();
      let body: unknown = undefined;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = { error: text.slice(0, 300) };
        }
      }
      if (res.ok) {
        // Most routes wrap the answer in { result }, list routes answer with the list itself.
        if (body && typeof body === "object" && !Array.isArray(body) && "result" in (body as object) && Object.keys(body as object).length <= 2) {
          return (body as { result: T }).result;
        }
        return body as T;
      }
      const wait = retryAfterSeconds(res.headers.get("Retry-After"));
      const err = errorFromResponse(res.status, body, res.headers.get("X-Request-Id") ?? undefined, wait);
      // 429 and 503 were not processed, so even unsafe calls may go again; other 5xx only when safe.
      const again = res.status === 429 || res.status === 503 || (safe && (res.status === 500 || res.status === 502 || res.status === 504));
      if (again && attempt < retries) {
        await sleep(wait !== undefined ? Math.min(wait, 60) * 1000 : backoffMs(attempt), o.signal);
        continue;
      }
      throw err;
    }
  }
}

export const serverUserAgent = (appInfo?: string) => `billstrato-node/${VERSION}${appInfo ? ` ${appInfo}` : ""}`;

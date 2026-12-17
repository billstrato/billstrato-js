/**
 * Every failed call throws a BillstratoError. Branch on `code`, never on the message:
 *
 * ```ts
 * try { await billstrato.customers.consumeCredits("user_42", "coins", 5, "render-8812") }
 * catch (e) { if (e instanceof BillstratoError && e.code === "insufficient_credits") showUpgrade() }
 * ```
 */
export class BillstratoError extends Error {
  /** Stable machine code without the `billstrato.` prefix, e.g. `insufficient_credits`. */
  readonly code: string;
  /** The code exactly as the API sent it. */
  readonly rawCode: string;
  /** HTTP status, 0 for network errors and timeouts. */
  readonly status: number;
  /** Per-field validation messages for 400 answers. */
  readonly fieldErrors?: Record<string, string[]>;
  /** The id of the request in Billstrato's logs, if the API sent one. */
  readonly requestId?: string;
  /** Seconds the API asked to wait (429). */
  readonly retryAfter?: number;

  constructor(message: string, init: { status: number; code?: string; fieldErrors?: Record<string, string[]>; requestId?: string; retryAfter?: number; cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    this.status = init.status;
    this.rawCode = init.code ?? "unknown";
    this.code = this.rawCode.replace(/^billstrato\./, "");
    this.fieldErrors = init.fieldErrors;
    this.requestId = init.requestId;
    this.retryAfter = init.retryAfter;
    if (init.cause !== undefined) (this as { cause?: unknown }).cause = init.cause;
  }
}

/** 400: a parameter is missing or wrong. See `fieldErrors`. */
export class InvalidRequestError extends BillstratoError {}
/** 401: the key is missing, wrong, expired or revoked. */
export class AuthenticationError extends BillstratoError {}
/** 402: something must be paid first: not enough credits (`insufficient_credits`), or the workspace needs a payment method for production (`billing_required`). */
export class PaymentRequiredError extends BillstratoError {}
/** 403: the key's preset does not allow this, or the data processing agreement is not accepted yet. */
export class PermissionError extends BillstratoError {}
/** 404: the customer, subscription or other object does not exist in this project and environment. */
export class NotFoundError extends BillstratoError {}
/** 409: the call conflicts with the current state, e.g. `already_subscribed`, `already_owned`, `entitlement_required_to_buy`. */
export class ConflictError extends BillstratoError {}
/** 429: too many requests. The SDK already retried; `retryAfter` says how long to wait. */
export class RateLimitError extends BillstratoError {}
/** 5xx: Billstrato or a provider failed. Safe calls were retried. */
export class ApiError extends BillstratoError {}
/** The request never got an answer: network down, DNS, TLS. */
export class ConnectionError extends BillstratoError {}
/** No answer within the timeout. */
export class TimeoutError extends BillstratoError {}
/** A webhook signature did not match, or the event is too old. */
export class SignatureVerificationError extends BillstratoError {}

export function errorFromResponse(status: number, body: unknown, requestId?: string, retryAfter?: number): BillstratoError {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; error_code?: unknown; field_errors?: unknown; message?: unknown };
  const message = typeof b.error === "string" ? b.error : typeof b.message === "string" ? b.message : `HTTP ${status}`;
  const init = {
    status,
    code: typeof b.error_code === "string" ? b.error_code : undefined,
    fieldErrors: b.field_errors && typeof b.field_errors === "object" ? (b.field_errors as Record<string, string[]>) : undefined,
    requestId,
    retryAfter,
  };
  switch (true) {
    case status === 400 || status === 422:
      return new InvalidRequestError(message, init);
    case status === 401:
      return new AuthenticationError(message, init);
    case status === 402:
      return new PaymentRequiredError(message, init);
    case status === 403:
      return new PermissionError(message, init);
    case status === 404:
      return new NotFoundError(message, init);
    case status === 409:
      return new ConflictError(message, init);
    case status === 429:
      return new RateLimitError(message, init);
    default:
      return new ApiError(message, init);
  }
}

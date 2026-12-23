import type { ErrorCode } from "../../client/src/error-codes";

export type { ErrorCode };

interface Refusal {
  readonly status: number;
  readonly detail: string;
}

const REFUSALS: Readonly<Record<ErrorCode, Refusal>> = {
  invalid_request: {
    status: 400,
    detail: "A value in this request is missing or not one it takes.",
  },
  request_too_large: {
    status: 413,
    detail: "This request is larger than the server takes.",
  },
  request_timeout: {
    status: 408,
    detail: "The body of this request did not arrive in time.",
  },
  too_many_requests: {
    status: 429,
    detail:
      "This key has too many requests in progress. Nothing was counted: send this one again shortly.",
  },
  invalid_api_key: {
    status: 401,
    detail:
      "This request needs a valid key: send `Authorization: Bearer <key>`.",
  },
  admin_key_required: {
    status: 403,
    detail: "This call needs the admin key.",
  },
  app_key_required: {
    status: 403,
    detail:
      "The admin key does not count or check usage. Create a key at POST /v1/admin/keys.",
  },
  ability_missing: {
    status: 403,
    detail: "This key was not made for this call.",
  },
  customer_not_allowed: {
    status: 403,
    detail: "This key works for one customer, and not for this one.",
  },
  meter_not_found: {
    status: 404,
    detail: "There is no meter with this name.",
  },
  cap_not_found: { status: 404, detail: "There is no cap with this id." },
  price_not_found: { status: 404, detail: "There is no price with this id." },
  key_not_found: { status: 404, detail: "There is no key with this id." },
  event_not_found: {
    status: 404,
    detail: "This customer has no event with this id.",
  },
  in_use: { status: 409, detail: "This meter is in use." },
  month_final: {
    status: 409,
    detail: "This month is final: nothing in it can change.",
  },
  not_found: { status: 404, detail: "There is nothing at this path." },
  method_not_allowed: {
    status: 405,
    detail: "This path does not take this method.",
  },
  internal: { status: 500, detail: "Something went wrong on the server." },
};

export interface AppErrorOptions {
  /** Replaces the code's own text; must be fit for the caller to read. */
  readonly detail?: string;
  readonly param?: string;
  /** For the server's log only. */
  readonly cause?: unknown;
  /** Logged with the refusal. Never anything the request said. */
  readonly note?: Readonly<Record<string, string | number | null>>;
}

/** The one error a refusal is thrown as; anything else is answered as `internal`, its message never sent. */
export class AppError extends Error {
  readonly status: number;
  readonly param: string | undefined;
  readonly note: AppErrorOptions["note"];

  constructor(
    readonly code: ErrorCode,
    options: AppErrorOptions = {},
  ) {
    const refusal = REFUSALS[code];
    super(options.detail ?? refusal.detail, { cause: options.cause });
    this.name = "AppError";
    this.status = refusal.status;
    this.param = options.param;
    this.note = options.note;
  }
}

export function found<T>(value: T | null, code: ErrorCode): T {
  if (value === null) throw new AppError(code);
  return value;
}

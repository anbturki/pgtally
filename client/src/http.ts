import type { EventOutcome } from "./closed-sets.js";
import type { ErrorCode } from "./error-codes.js";

export interface ClientSettings {
  /** The server's address, such as `http://127.0.0.1:3430`. */
  readonly url: string;
  readonly key: string;
  readonly fetch?: typeof fetch;
}

interface Problem {
  readonly detail?: string;
  readonly code?: ErrorCode;
  readonly param?: string;
}

export interface MeteringErrorFacts {
  readonly code: ErrorCode | EventOutcome | "unknown";
  readonly status: number;
  /** The field the refusal is about. */
  readonly param: string | null;
  readonly requestId: string | null;
}

/** A refusal from the server. */
export class MeteringError extends Error implements MeteringErrorFacts {
  override readonly name = "MeteringError";
  readonly code: MeteringErrorFacts["code"];
  readonly status: number;
  readonly param: string | null;
  readonly requestId: string | null;

  constructor(message: string, facts: MeteringErrorFacts) {
    super(message);
    this.code = facts.code;
    this.status = facts.status;
    this.param = facts.param;
    this.requestId = facts.requestId;
  }
}

export interface Call {
  readonly method?: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
  readonly body?: unknown;
}

export type Send = (call: Call) => Promise<Response>;

async function refusalOf(response: Response): Promise<MeteringError> {
  const { status, headers } = response;
  const problem = (await response.json().catch(() => null)) as Problem | null;
  const message =
    problem?.detail ?? `The server answered with status ${status}.`;
  return new MeteringError(message, {
    code: problem?.code ?? "unknown",
    status,
    param: problem?.param ?? null,
    requestId: headers.get("x-request-id"),
  });
}

export function createSend(settings: ClientSettings): Send {
  const base = settings.url.replace(/\/+$/, "");
  const send = settings.fetch ?? fetch;
  return async ({ method = "GET", path, query, body }) => {
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const response = await send(url, {
      method,
      headers: {
        authorization: `Bearer ${settings.key}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw await refusalOf(response);
    return response;
  };
}

export const readJson = async <T>(response: Promise<Response>): Promise<T> =>
  (await (await response).json()) as T;

import { AppError } from "../errors";
import { failureOf, type Logger } from "../logger";

/** Problem details (RFC 9457): `code` is the part to act on. */
export function errorResponse(logger: Logger, error: unknown): Response {
  const known =
    error instanceof AppError
      ? error
      : new AppError("internal", { cause: error });
  if (known !== error) logger.error(failureOf(error), "request failed");
  const { status, code, message, param, note } = known;
  if (note !== undefined) logger.warn({ code, ...note }, "request refused");
  const response = Response.json(
    { status, code, detail: message, param },
    { status, headers: { "content-type": "application/problem+json" } },
  );
  if (code === "too_many_requests") {
    response.headers.set("retry-after", "1");
  }
  if (code === "invalid_api_key") {
    response.headers.set("www-authenticate", "Bearer");
  }
  return response;
}

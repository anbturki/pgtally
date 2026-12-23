import type { z } from "zod";
import { readCapped } from "../adapters/capped-body";
import type { PageRequest, Position } from "../application/metering-store";
import { PAGE_LIMIT } from "../constants";
import { AppError } from "../errors";
import { failureOf } from "../logger";

/** For the whole body: one that trickles in would hold a connection, and a stopping server, for ever. */
const BODY_TIMEOUT_MS = 30_000;
/** Far more than any call needs. Parsing and checking millions of tiny ones costs a hundred times the memory of the body. */
const MAX_JSON_PARTS = 10_000;
const MAX_CURSOR_LENGTH = 1_024;

const PAGE_PARAMS: readonly string[] = ["limit", "cursor"];

const refuse = (param: string | undefined, detail: string) =>
  new AppError("invalid_request", { param, detail });

/** The first problem, by the field it is in. Never the value: it may name a customer. */
export function parsed<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  name?: string,
): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const isUnknownField = issue?.code === "unrecognized_keys";
  const field = isUnknownField ? issue.keys[0] : undefined;
  const path = [...(issue?.path ?? []), field].filter(
    (part) => part !== undefined,
  );
  const param = path.length > 0 ? path.join(".") : name;
  if (isUnknownField) {
    throw refuse(param, `\`${param}\` is not a field this server takes.`);
  }
  const where = param === undefined ? "The body" : `\`${param}\``;
  throw refuse(param, `${where} is not valid: ${issue?.message}`);
}

async function bytesOf(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  const deadline = AbortSignal.timeout(BODY_TIMEOUT_MS);
  const read = () =>
    readCapped(request, maxBytes, deadline).catch((cause) => {
      throw deadline.aborted ? new AppError("request_timeout") : cause;
    });
  const bytes = declared > maxBytes ? null : await read();
  if (bytes === null) throw new AppError("request_too_large");
  return bytes;
}

const [QUOTE, BACKSLASH, ...PART_STARTS] = Buffer.from('"\\,[{');

/** Whether the JSON holds more members, items and brackets than allowed, read without building any of it. */
function hasTooManyParts(json: Uint8Array): boolean {
  let parts = 0;
  let isInString = false;
  for (let index = 0; index < json.length; index += 1) {
    const byte = json[index];
    if (byte === QUOTE) isInString = !isInString;
    else if (isInString && byte === BACKSLASH) index += 1;
    else if (!isInString && PART_STARTS.includes(byte ?? 0)) parts += 1;
    if (parts > MAX_JSON_PARTS) return true;
  }
  return false;
}

export async function jsonBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  maxBytes: number,
): Promise<z.infer<Schema>> {
  const bytes = await bytesOf(request, maxBytes);
  if (hasTooManyParts(bytes)) {
    throw refuse(undefined, `The body has over ${MAX_JSON_PARTS} parts.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new AppError("invalid_request", {
      detail: "The body must be JSON.",
      note: {
        error: failureOf(error).error,
        receivedBytes: bytes.byteLength,
        declaredBytes: request.headers.get("content-length"),
      },
    });
  }
  return parsed(schema, value);
}

function positionIn(
  cursor: string,
  schema: z.ZodType<Position>,
): Position | null {
  if (cursor.length > MAX_CURSOR_LENGTH) return null;
  try {
    const text = Buffer.from(cursor, "base64url").toString("utf8");
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** `schema` is what a place in this list looks like, so a cursor of another list is refused. */
export function pageOf(
  query: URLSearchParams,
  schema: z.ZodType<Position>,
): PageRequest {
  const limit = Number(query.get("limit") ?? PAGE_LIMIT.default);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_LIMIT.maximum) {
    throw refuse("limit", `\`limit\` is 1 to ${PAGE_LIMIT.maximum}.`);
  }
  const cursor = query.get("cursor");
  if (cursor === null) return { limit, after: null };
  const after = positionIn(cursor, schema);
  if (after === null) {
    throw refuse("cursor", "`cursor` is not one this server gave.");
  }
  return { limit, after };
}

export const cursorOf = (position: string | null): string | null =>
  position === null ? null : Buffer.from(position).toString("base64url");

/** A query parameter, `null` when it is left out. A name this call does not take is refused, or a mistyped filter would answer for everything. */
export function queryOf<Shape extends z.ZodRawShape>(
  query: URLSearchParams,
  schema: z.ZodObject<Shape>,
): z.infer<z.ZodObject<Shape>> {
  const given = [...query].filter(([name]) => !PAGE_PARAMS.includes(name));
  return parsed(schema.strict(), Object.fromEntries(given)) as z.infer<
    z.ZodObject<Shape>
  >;
}

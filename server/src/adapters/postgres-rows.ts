import { z } from "zod";
import type {
  Alert,
  Cap,
  Key,
  Meter,
  Page,
  Price,
  StoredEvent,
  Total,
} from "../../../client/src/types";
import { monthOf } from "../application/calendar";
import type { PageRequest } from "../application/metering-store";
import { ABILITIES, ALERT_STATUSES, PERIODS } from "../constants";
import type { Query } from "./postgres-database";

const instant = z.date().transform((date) => date.toISOString());
const period = z.enum(PERIODS);
/** Postgres gives a `bigint` as text; these were safe whole numbers when they were stored. */
const whole = z.coerce.number();

export const tiersColumn = z.array(
  z.object({ up_to: z.number().nullable(), amount: z.string() }),
);

export const meterRow = z.object({
  name: z.string(),
  unit: z.string(),
  description: z.string().nullable(),
  created_at: instant,
  updated_at: instant,
}) satisfies z.ZodType<Meter>;

export const keyRow = z.object({
  id: z.string(),
  name: z.string(),
  hint: z.string(),
  abilities: z.array(z.enum(ABILITIES)),
  customer: z.string().nullable(),
  created_at: instant,
  expires_at: instant.nullable(),
  revoked_at: instant.nullable(),
}) satisfies z.ZodType<Key>;

export const capRow = z.object({
  id: z.string(),
  customer: z.string().nullable(),
  meter: z.string(),
  period,
  limit: whole.nullable(),
  stops: z.boolean(),
  alert_at: z.array(z.number()),
  created_at: instant,
  updated_at: instant,
}) satisfies z.ZodType<Cap>;

export const priceRow = z.object({
  id: z.string(),
  customer: z.string().nullable(),
  meter: z.string(),
  from_month: z.string().transform(monthOf),
  currency: z.string(),
  per: whole,
  tiers: tiersColumn,
  created_at: instant,
  updated_at: instant,
}) satisfies z.ZodType<Price>;

export const eventRow = z.object({
  id: z.string(),
  customer: z.string(),
  meter: z.string(),
  quantity: whole,
  at: instant,
  received_at: instant,
  key_id: z.string(),
  voided_at: instant.nullable(),
}) satisfies z.ZodType<StoredEvent>;

export const totalRow = z.object({
  customer: z.string(),
  meter: z.string(),
  period,
  start: z.string(),
  quantity: z.string(),
  events: whole,
}) satisfies z.ZodType<Total>;

export const alertRow = z.object({
  id: z.string(),
  customer: z.string(),
  meter: z.string(),
  period,
  period_start: z.string(),
  threshold: z.number(),
  limit: whole,
  used: z.string(),
  status: z.enum(ALERT_STATUSES),
  attempts: z.number(),
  last_failure: z.string().nullable(),
  created_at: instant,
  delivered_at: instant.nullable(),
}) satisfies z.ZodType<Alert>;

export async function readOne<Schema extends z.ZodType>(
  sql: Query,
  schema: Schema,
  text: string,
  values: readonly unknown[],
): Promise<z.infer<Schema> | null> {
  const [row] = await sql.query(text, values);
  return row === undefined ? null : schema.parse(row);
}

/** Reads one row more than asked for, to know whether another page follows. */
export async function readPage<Schema extends z.ZodType>(
  sql: Query,
  {
    text,
    values,
  }: { readonly text: string; readonly values: readonly unknown[] },
  shape: {
    readonly schema: Schema;
    readonly limit: number;
    /** The columns the list is ordered by. */
    readonly position: readonly string[];
  },
): Promise<Page<z.infer<Schema>>> {
  const rows = await sql.query(`${text} limit $${values.length + 1}`, [
    ...values,
    shape.limit + 1,
  ]);
  const shown = rows.slice(0, shape.limit);
  const last = shown.at(-1);
  const hasMore = rows.length > shape.limit && last !== undefined;
  const place = shape.position.map((column) => String(last?.[column]));
  return {
    data: shown.map((row) => shape.schema.parse(row)),
    next_cursor: hasMore ? JSON.stringify(place) : null,
  };
}

/** The parts of the last row's place, one for each column, `null` on the first page. */
export const placeOf = (
  { after }: PageRequest,
  columns: number,
): readonly (string | null)[] =>
  Array.from({ length: columns }, (_, index) => after?.[index] ?? null);

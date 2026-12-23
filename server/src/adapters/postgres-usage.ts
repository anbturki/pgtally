import { z } from "zod";
import type { BlockingCap } from "../../../client/src/types";
import { endOf, finalAtOf, startOf } from "../application/calendar";
import type { MeteringStore, UsageStore } from "../application/metering-store";
import type { PricedUsage } from "../application/pricing";
import { PERIOD, type Period } from "../constants";
import type { Database, Query } from "./postgres-database";
import { clock, waitForWriters } from "./postgres-months";
import { capsInForce } from "./postgres-recording";
import {
  eventRow,
  placeOf,
  readPage,
  tiersColumn,
  totalRow,
} from "./postgres-rows";

/** With the meter's name, so a missing meter is told apart from an unused one. */
const USED = `
  select t.period, t.quantity::text as quantity from metering.meters m
  left join metering.totals t on t.meter = m.name and t.customer = $2
    and ((t.period = '${PERIOD.day}' and t.start = $3) or (t.period = '${PERIOD.month}' and t.start = $4))
  where m.name = $1`;

const usedRow = z.object({
  period: z.string().nullable(),
  quantity: z.coerce.bigint().nullable(),
});

const EVENTS = `
  select e.id, e.customer, e.meter, e.quantity, e.occurred_at as at, e.received_at,
    e.key_id, e.voided_at, e.position::text as position
  from metering.events e
  where ($1::text is null or e.customer = $1)
    and ($2::int8 is null or e.position < $2)
  order by e.position desc`;

const TOTALS = `
  select t.period, t.start::text as start, t.customer, t.meter,
    t.quantity::text as quantity, t.events
  from metering.totals t
  where t.period = $1 and t.events > 0
    and ($2::text is null or t.customer = $2)
    and ($3::text is null or t.meter = $3)
    and ($4::date is null or t.start >= $4)
    and ($5::date is null or t.start < $5)
    and ($6::date is null or t.start < $6
      or (t.start = $6 and (t.customer, t.meter) > ($7::text, $8::text)))
  order by t.start desc, t.customer, t.meter`;

const CUSTOMERS = `
  select t.customer from metering.totals t
  where t.period = '${PERIOD.month}' and t.start = $1 and t.events > 0
    and ($2::text is null or t.customer = $2)
    and ($3::text is null or t.customer > $3)
  group by t.customer order by t.customer`;

/** The customer's own price comes before the one for all, and then the newest that has begun. */
const PRICED = `
  select t.customer, t.meter, m.unit, t.quantity::text as quantity, t.events,
    p.currency, p.per, p.tiers
  from metering.totals t
  join metering.meters m on m.name = t.meter
  left join lateral (
    select f.currency, f.per, f.tiers from (
      (select 1 as place, o.currency, o.per, o.tiers from metering.prices o
       where o.meter = t.meter and o.customer = t.customer and o.from_month <= t.start
       order by o.from_month desc limit 1)
      union all
      (select 2 as place, a.currency, a.per, a.tiers from metering.prices a
       where a.meter = t.meter and a.customer is null and a.from_month <= t.start
       order by a.from_month desc limit 1)
    ) f
    order by f.place limit 1
  ) p on true
  where t.period = '${PERIOD.month}' and t.start = $1 and t.events > 0
    and t.customer = any($2::text[])
  order by t.customer, t.meter`;

const customerRow = z.object({ customer: z.string() });
const pricedRow = z
  .object({
    customer: z.string(),
    meter: z.string(),
    unit: z.string(),
    quantity: z.string(),
    events: z.coerce.number(),
    currency: z.string().nullable(),
    per: z.coerce.number().nullable(),
    tiers: tiersColumn.nullable(),
  })
  .transform(({ currency, per, tiers, ...usage }): PricedUsage => {
    const isPriced = currency !== null && per !== null && tiers !== null;
    return { ...usage, price: isPriced ? { currency, per, tiers } : null };
  });

interface Question {
  readonly customer: string;
  readonly meter: string;
  readonly quantity: number;
}

async function answered(sql: Query, question: Question) {
  const { customer, meter, quantity } = question;
  const now = await clock(sql);
  const startNow = (period: Period) => startOf(period, now);
  const rows = await sql.query(USED, [
    meter,
    customer,
    startNow(PERIOD.day),
    startNow(PERIOD.month),
  ]);
  if (rows.length === 0) return null;
  const used = new Map(
    rows
      .map((row) => usedRow.parse(row))
      .map(({ period, quantity }) => [period, quantity ?? 0n]),
  );
  const caps = await capsInForce(sql, [{ customer, meter }]);
  const blocking = caps.filter(({ period, limit, stops }) => {
    if (limit === null || !stops) return false;
    return (used.get(period) ?? 0n) + BigInt(quantity) > BigInt(limit);
  });
  return {
    allowed: blocking.length === 0,
    blocked_by: blocking.map(
      ({ period }): BlockingCap => ({
        meter,
        period,
        resets_at: endOf(period, startNow(period)).toISOString(),
      }),
    ),
  };
}

export function createPostgresUsage(
  database: Database,
  lateDays: number,
): Pick<MeteringStore, Exclude<keyof UsageStore, "record" | "voidEvent">> {
  return {
    check: (customer, meter, quantity) =>
      answered(database, { customer, meter, quantity }),
    events: (page, customer) =>
      readPage(
        database,
        { text: EVENTS, values: [customer, ...placeOf(page, 1)] },
        { schema: eventRow, limit: page.limit, position: ["position"] },
      ),
    totals: (page, { period, customer, meter, from, to }) =>
      readPage(
        database,
        {
          text: TOTALS,
          values: [period, customer, meter, from, to, ...placeOf(page, 3)],
        },
        {
          schema: totalRow,
          limit: page.limit,
          position: ["start", "customer", "meter"],
        },
      ),
    pricedMonth: (page, { monthStart, customer }) =>
      database.transaction(async (sql) => {
        const finalAt = finalAtOf(monthStart, lateDays);
        const isFinal = (await clock(sql)) >= finalAt;
        if (isFinal) await waitForWriters(sql, monthStart);
        const { data, next_cursor } = await readPage(
          sql,
          {
            text: CUSTOMERS,
            values: [monthStart, customer, ...placeOf(page, 1)],
          },
          { schema: customerRow, limit: page.limit, position: ["customer"] },
        );
        const names = data.map((row) => row.customer);
        const rows = await sql.query(PRICED, [monthStart, names]);
        const usage = rows.map((row) => pricedRow.parse(row));
        return { isFinal, finalAt, page: { data: usage, next_cursor } };
      }),
  };
}

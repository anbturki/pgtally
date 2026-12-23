import { z } from "zod";
import type { EventResult } from "../../../client/src/types";
import { startOf } from "../application/calendar";
import type { UsageStore } from "../application/metering-store";
import {
  type CapInForce,
  type Decision,
  decide,
  type EventToRecord,
  type NewAlert,
  type RecordedEvent,
  type Slot,
  type SlotChange,
  type SlotTotal,
  slotKey,
  slotsOf,
  type TimedEvent,
  timeRefusal,
} from "../application/recording";
import { ALERT_STATUS, PERIOD, PERIODS } from "../constants";
import {
  type Database,
  isDeadlock,
  isMissingReference,
  type Query,
} from "./postgres-database";
import { holdMeters } from "./postgres-meter-locks";
import { clock, holdOpen, isHeldOpen } from "./postgres-months";
import { eventRow, readOne } from "./postgres-rows";

export interface RecordingSettings {
  readonly lateDays: number;
  /** Whether alerts have anywhere to go. */
  readonly hasWebhook: boolean;
  readonly onAlert: () => void;
}

const MAX_RUNS = 10;

/** The same id was being counted by another request, under other totals. The next run finds it counted. */
class CountedMeanwhile extends Error {}

/** Undoes the empty totals made on the way. */
class NothingCounted extends Error {
  constructor(readonly results: readonly EventResult[]) {
    super("no event was counted");
  }
}

/** Holds each meter against deletion. */
const METERS = `
  select m.name from metering.meters m
  where m.name = any($1::text[]) order by m.name for key share`;

const SLOTS = `
  unnest($1::text[], $2::date[], $3::text[], $4::text[])
    as s (period, start, customer, meter)`;

/** Always in this order, so two requests never wait for each other. */
const MAKE_TOTALS = `
  insert into metering.totals (period, start, customer, meter)
  select s.period, s.start, s.customer, s.meter from ${SLOTS}
  order by s.period, s.start, s.customer, s.meter
  on conflict do nothing`;

const LOCK_TOTALS = `
  select t.period, t.start::text as start, t.customer, t.meter, t.quantity::text as quantity
  from metering.totals t
  where (t.period, t.start, t.customer, t.meter) in (
    select s.period, s.start, s.customer, s.meter from ${SLOTS})
  order by t.period, t.start, t.customer, t.meter
  for update`;

const KNOWN = `
  select e.customer, e.id, e.meter, e.quantity, e.occurred_at as at
  from unnest($1::text[], $2::text[]) as g (customer, id)
  join metering.events e on e.customer = g.customer and e.id = g.id`;

const CAP_FIELDS = `g.customer, c.meter, c.period, c."limit", c.stops, c.alert_at`;

/** A customer's own cap comes before the one for all. Read apart, so that each is found by the index however many customers have one. */
const CAPS = `
  with g as (select * from unnest($1::text[], $2::text[]) as g (customer, meter))
  select distinct on (f.customer, f.meter, f.period) f.* from (
    select ${CAP_FIELDS}, 1 as place
    from g join metering.caps c on c.meter = g.meter and c.customer = g.customer
    union all
    select ${CAP_FIELDS}, 2 as place
    from g join metering.caps c on c.meter = g.meter and c.customer is null
  ) f
  order by f.customer, f.meter, f.period, f.place`;

const ADD_EVENTS = `
  insert into metering.events (customer, id, meter, quantity, occurred_at, key_id)
  select n.customer, n.id, n.meter, n.quantity, n.at, $6
  from unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::timestamptz[])
    as n (customer, id, meter, quantity, at)
  order by n.customer, n.id
  on conflict do nothing
  returning 1`;

const ADD_TO_TOTALS = `
  update metering.totals t
  set quantity = t.quantity + s.added, events = t.events + s.events
  from unnest($1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::bigint[])
    as s (period, start, customer, meter, added, events)
  where t.period = s.period and t.start = s.start
    and t.customer = s.customer and t.meter = s.meter`;

const ADD_ALERTS = `
  insert into metering.alerts
    (id, customer, meter, period, period_start, "limit", threshold, used, status)
  select n.id, n.customer, n.meter, n.period, n.period_start, n."limit", n.threshold, n.used, n.status
  from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::date[],
              $6::bigint[], $7::int4[], $8::numeric[], $9::text[])
    as n (id, customer, meter, period, period_start, "limit", threshold, used, status)
  on conflict do nothing
  returning status`;

const meterNameRow = z.object({ name: z.string() });
const slotTotalRow = z.object({
  period: z.enum(PERIODS),
  start: z.string(),
  customer: z.string(),
  meter: z.string(),
  quantity: z.coerce.bigint(),
}) satisfies z.ZodType<SlotTotal>;
const knownRow = z.object({
  customer: z.string(),
  id: z.string(),
  meter: z.string(),
  quantity: z.coerce.number(),
  at: z.date(),
}) satisfies z.ZodType<RecordedEvent>;
export const capInForceRow = z
  .object({
    customer: z.string(),
    meter: z.string(),
    period: z.enum(PERIODS),
    limit: z.coerce.number().nullable(),
    stops: z.boolean(),
    alert_at: z.array(z.number()),
  })
  .transform(
    ({ alert_at, ...cap }): CapInForce => ({
      ...cap,
      alertAt: alert_at,
    }),
  );

const slotColumns = (slots: readonly Slot[]) => [
  slots.map(({ period }) => period),
  slots.map(({ start }) => start),
  slots.map(({ customer }) => customer),
  slots.map(({ meter }) => meter),
];

async function lockTotals(
  sql: Query,
  events: readonly TimedEvent[],
): Promise<readonly SlotTotal[]> {
  const slots = new Map(
    events.flatMap(slotsOf).map((slot) => [slotKey(slot), slot]),
  );
  if (slots.size === 0) return [];
  const columns = slotColumns([...slots.values()]);
  await sql.query(MAKE_TOTALS, columns);
  const rows = await sql.query(LOCK_TOTALS, columns);
  return rows.map((row) => slotTotalRow.parse(row));
}

export async function capsInForce(
  sql: Query,
  uses: readonly { readonly customer: string; readonly meter: string }[],
): Promise<readonly CapInForce[]> {
  const pairs = new Map(
    uses.map((use) => [JSON.stringify([use.customer, use.meter]), use]),
  );
  const distinct = [...pairs.values()];
  const rows = await sql.query(CAPS, [
    distinct.map(({ customer }) => customer),
    distinct.map(({ meter }) => meter),
  ]);
  return rows.map((row) => capInForceRow.parse(row));
}

async function addEvents(
  sql: Query,
  events: readonly TimedEvent[],
  keyId: string,
): Promise<void> {
  const added = await sql.query(ADD_EVENTS, [
    events.map(({ customer }) => customer),
    events.map(({ id }) => id),
    events.map(({ meter }) => meter),
    events.map(({ quantity }) => quantity),
    events.map(({ at }) => at),
    keyId,
  ]);
  if (added.length < events.length) throw new CountedMeanwhile();
}

const addToTotals = (sql: Query, changes: readonly SlotChange[]) =>
  sql.query(ADD_TO_TOTALS, [
    ...slotColumns(changes),
    changes.map(({ added }) => String(added)),
    changes.map(({ events }) => events),
  ]);

/** Whether any of them is to be sent. */
async function addAlerts(
  sql: Query,
  alerts: readonly NewAlert[],
  hasWebhook: boolean,
): Promise<boolean> {
  if (alerts.length === 0) return false;
  const statusOf = ({ isHighest }: NewAlert) =>
    hasWebhook && isHighest ? ALERT_STATUS.pending : ALERT_STATUS.not_sent;
  const added = await sql.query(ADD_ALERTS, [
    alerts.map(() => Bun.randomUUIDv7()),
    alerts.map(({ customer }) => customer),
    alerts.map(({ meter }) => meter),
    alerts.map(({ period }) => period),
    alerts.map(({ period_start }) => period_start),
    alerts.map(({ limit }) => limit),
    alerts.map(({ threshold }) => threshold),
    alerts.map(({ used }) => used),
    alerts.map(statusOf),
  ]);
  return added.some(({ status }) => status === ALERT_STATUS.pending);
}

const monthStartOf = ({ at }: Pick<TimedEvent, "at">) =>
  startOf(PERIOD.month, at);

async function decided(
  sql: Query,
  events: readonly EventToRecord[],
  lateDays: number,
): Promise<Decision> {
  const arrivedAt = await clock(sql);
  const timed = events.map(({ at, ...event }) => ({
    ...event,
    at: at ?? arrivedAt,
    isAtGiven: at !== null,
  }));
  const names = [...new Set(timed.map(({ meter }) => meter))];
  await holdMeters(sql, names);
  const rows = await sql.query(METERS, [names]);
  const meters = new Set(rows.map((row) => meterNameRow.parse(row).name));
  const countableAt = (now: Date) =>
    timed.filter(
      ({ meter, at }) =>
        meters.has(meter) && timeRefusal(at, now, lateDays) === null,
    );
  await holdOpen(sql, countableAt(arrivedAt).map(monthStartOf));
  /** Nothing is countable later that was not on arrival, save what was ahead by a hair: its month is far from final. */
  const now = await clock(sql);
  const countable = countableAt(now);
  const totals = await lockTotals(sql, countable);
  const known = await sql.query(KNOWN, [
    timed.map(({ customer }) => customer),
    timed.map(({ id }) => id),
  ]);
  return decide(timed, {
    now,
    lateDays,
    meters,
    totals,
    known: known.map((row) => knownRow.parse(row)),
    caps: await capsInForce(sql, countable),
  });
}

const VOIDED_COLUMNS = `e.id, e.customer, e.meter, e.quantity, e.occurred_at as at,
  e.received_at, e.key_id, e.voided_at`;
const EVENT = `
  select ${VOIDED_COLUMNS} from metering.events e
  where e.customer = $1 and e.id = $2`;
const VOID = `
  update metering.events e set voided_at = now()
  where e.customer = $1 and e.id = $2 and e.voided_at is null
  returning ${VOIDED_COLUMNS}`;

export function createPostgresRecording(
  database: Database,
  { lateDays, hasWebhook, onAlert }: RecordingSettings,
): Pick<UsageStore, "record" | "voidEvent"> {
  async function recordOnce(
    keyId: string,
    events: readonly EventToRecord[],
  ): Promise<readonly EventResult[]> {
    const { results, hasAlert } = await database.transaction(async (sql) => {
      const decision = await decided(sql, events, lateDays);
      const { results, counted, changes, alerts } = decision;
      if (counted.length === 0) throw new NothingCounted(results);
      await addEvents(sql, counted, keyId);
      await addToTotals(sql, changes);
      const hasAlert = await addAlerts(sql, alerts, hasWebhook);
      return { results, hasAlert };
    });
    if (hasAlert) onAlert();
    return results;
  }

  return {
    async record(keyId, events) {
      for (let run = 1; ; run += 1) {
        try {
          return await recordOnce(keyId, events);
        } catch (error) {
          if (error instanceof NothingCounted) return error.results;
          const isWorthAnother =
            error instanceof CountedMeanwhile ||
            isDeadlock(error) ||
            isMissingReference(error);
          if (!isWorthAnother || run === MAX_RUNS) throw error;
        }
      }
    },
    voidEvent: (customer, id) =>
      database.transaction(async (sql) => {
        const event = await readOne(sql, eventRow, EVENT, [customer, id]);
        if (event === null || event.voided_at !== null) return event;
        const { meter, quantity } = event;
        const at = new Date(event.at);
        const isOpen = await isHeldOpen(sql, monthStartOf({ at }), lateDays);
        if (!isOpen) return "month_final";
        const slots = slotsOf({ customer, meter, at });
        await sql.query(LOCK_TOTALS, slotColumns(slots));
        const voided = await readOne(sql, eventRow, VOID, [customer, id]);
        if (voided === null)
          return readOne(sql, eventRow, EVENT, [customer, id]);
        const taken = { added: -BigInt(quantity), events: -1 };
        await addToTotals(
          sql,
          slots.map((slot) => ({ ...slot, ...taken })),
        );
        return voided;
      }),
  };
}

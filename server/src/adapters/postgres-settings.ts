import { firstDayOf } from "../application/calendar";
import type {
  MeterToKeep,
  PageRequest,
  SettingsStore,
} from "../application/metering-store";
import {
  type Database,
  isMissingReference,
  type Query,
} from "./postgres-database";
import { takeMeter } from "./postgres-meter-locks";
import { isHeldOpen } from "./postgres-months";
import {
  capRow,
  meterRow,
  placeOf,
  priceRow,
  readOne,
  readPage,
} from "./postgres-rows";

const METER_COLUMNS =
  "m.name, m.unit, m.description, m.created_at, m.updated_at";
const METER = `select ${METER_COLUMNS} from metering.meters m where m.name = $1`;
const METERS = `
  select ${METER_COLUMNS} from metering.meters m
  where $1::text is null or m.name > $1 order by m.name`;
const LOCK_METER = `${METER} for update`;
const IS_COUNTED =
  "select 1 from metering.totals t where t.meter = $1 and t.events > 0 limit 1";
const ADD_METER = `
  insert into metering.meters as m (name, unit, description) values ($1, $2, $3)
  on conflict (name) do nothing
  returning ${METER_COLUMNS}`;
const CHANGE_METER = `
  update metering.meters m set unit = $2, description = $3, updated_at = now()
  where m.name = $1
  returning ${METER_COLUMNS}`;
/** Left by events that came to be refused. */
const DELETE_EMPTY_TOTALS =
  "delete from metering.totals t where t.meter = $1 and t.events = 0";
const DELETE_METER =
  "delete from metering.meters m where m.name = $1 returning 1";

const CAP_COLUMNS = `c.id, c.customer, c.meter, c.period, c."limit", c.stops,
  c.alert_at, c.created_at, c.updated_at`;
const CAP = `select ${CAP_COLUMNS} from metering.caps c where c.id = $1`;
const SAVE_CAP = `
  insert into metering.caps as c (id, customer, meter, period, "limit", stops, alert_at)
  values ($1, $2, $3, $4, $5, $6, $7)
  on conflict (meter, period, customer) do update
    set "limit" = excluded."limit", stops = excluded.stops,
      alert_at = excluded.alert_at, updated_at = now()
  returning ${CAP_COLUMNS}`;

const PRICE_COLUMNS = `p.id, p.customer, p.meter, p.from_month::text as from_month,
  p.currency, p.per, p.tiers, p.created_at, p.updated_at`;
const PRICE = `select ${PRICE_COLUMNS} from metering.prices p where p.id = $1`;
const SAVE_PRICE = `
  insert into metering.prices as p (id, customer, meter, from_month, currency, per, tiers)
  values ($1, $2, $3, $4, $5, $6, $7)
  on conflict (meter, customer, from_month) do update
    set currency = excluded.currency, per = excluded.per,
      tiers = excluded.tiers, updated_at = now()
  returning ${PRICE_COLUMNS}`;

/** Newest first, for the lists whose rows have an id. */
const listed = (columns: string, table: string) => `
  select ${columns} from ${table}
  where ($1::text is null or customer = $1) and ($2::text is null or meter = $2)
    and ($3::uuid is null or id < $3)
  order by id desc`;
const CAPS = listed(CAP_COLUMNS, "metering.caps c");
const PRICES = listed(PRICE_COLUMNS, "metering.prices p");

const BY_ID = ["id"];

type MeterSettings = Pick<
  SettingsStore,
  "meter" | "meters" | "saveMeter" | "deleteMeter"
>;

const isCounted = async (sql: Query, name: string): Promise<boolean> =>
  (await sql.query(IS_COUNTED, [name])).length > 0;

/** Waits for the requests that count on it and holds up new ones, so its unit and caps never change under them. */
async function lockedMeter(sql: Query, name: string) {
  await takeMeter(sql, name);
  return readOne(sql, meterRow, LOCK_METER, [name]);
}

/** `null` when there is one already. */
const addMeter = (sql: Query, { name, unit, description }: MeterToKeep) =>
  readOne(sql, meterRow, ADD_METER, [name, unit, description]);

/** `null` when it was deleted meanwhile. */
async function changeMeter(sql: Query, meter: MeterToKeep) {
  const { name, unit, description } = meter;
  const now = await lockedMeter(sql, name);
  if (now === null) return null;
  const isNewUnit = now.unit !== unit;
  if (isNewUnit && (await isCounted(sql, name))) return "in_use";
  return readOne(sql, meterRow, CHANGE_METER, [name, unit, description]);
}

function createMeters(database: Database): MeterSettings {
  return {
    meter: (name) => readOne(database, meterRow, METER, [name]),
    meters: (page) =>
      readPage(
        database,
        { text: METERS, values: placeOf(page, 1) },
        { schema: meterRow, limit: page.limit, position: ["name"] },
      ),
    saveMeter: (meter) =>
      database.transaction(async (sql) => {
        for (;;) {
          const saved =
            (await addMeter(sql, meter)) ?? (await changeMeter(sql, meter));
          if (saved !== null) return saved;
        }
      }),
    async deleteMeter(name) {
      try {
        return await database.transaction(async (sql) => {
          const meter = await lockedMeter(sql, name);
          if (meter === null) return "missing";
          await sql.query(DELETE_EMPTY_TOTALS, [name]);
          await sql.query(DELETE_METER, [name]);
          return "deleted";
        });
      } catch (error) {
        if (isMissingReference(error)) return "in_use";
        throw error;
      }
    },
  };
}

type CapSettings = Pick<SettingsStore, "caps" | "saveCap" | "deleteCap">;

/** `null` when the meter it names does not exist. */
async function unlessMeterMissing<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    if (isMissingReference(error)) return null;
    throw error;
  }
}

function createCaps(database: Database): CapSettings {
  return {
    caps: (page, { customer, meter }) =>
      readPage(
        database,
        { text: CAPS, values: [customer, meter, ...placeOf(page, 1)] },
        { schema: capRow, limit: page.limit, position: BY_ID },
      ),
    saveCap: (cap) =>
      database.transaction(async (sql) => {
        const meter = await lockedMeter(sql, cap.meter);
        if (meter === null) return null;
        return readOne(sql, capRow, SAVE_CAP, [
          cap.id,
          cap.customer,
          cap.meter,
          cap.period,
          cap.limit,
          cap.stops,
          cap.alert_at,
        ]);
      }),
    deleteCap: (id) =>
      database.transaction(async (sql) => {
        const cap = await readOne(sql, capRow, CAP, [id]);
        if (cap === null) return false;
        await lockedMeter(sql, cap.meter);
        const rows = await sql.query(
          "delete from metering.caps c where c.id = $1 returning 1",
          [id],
        );
        return rows.length > 0;
      }),
  };
}

type PriceSettings = Pick<
  SettingsStore,
  "prices" | "savePrice" | "deletePrice"
>;

function createPrices(database: Database, lateDays: number): PriceSettings {
  const isOpen = (sql: Query, month: string) =>
    isHeldOpen(sql, firstDayOf(month), lateDays);
  return {
    prices: (page: PageRequest, { customer, meter }) =>
      readPage(
        database,
        { text: PRICES, values: [customer, meter, ...placeOf(page, 1)] },
        { schema: priceRow, limit: page.limit, position: BY_ID },
      ),
    savePrice: (price) =>
      unlessMeterMissing(
        database.transaction(async (sql) => {
          if (!(await isOpen(sql, price.from_month))) return "month_final";
          const [row] = await sql.query(SAVE_PRICE, [
            price.id,
            price.customer,
            price.meter,
            firstDayOf(price.from_month),
            price.currency,
            price.per,
            JSON.stringify(price.tiers),
          ]);
          return priceRow.parse(row);
        }),
      ),
    deletePrice: (id) =>
      database.transaction(async (sql) => {
        const price = await readOne(sql, priceRow, PRICE, [id]);
        if (price === null) return "missing";
        if (!(await isOpen(sql, price.from_month))) return "month_final";
        await sql.query("delete from metering.prices p where p.id = $1", [id]);
        return "deleted";
      }),
  };
}

export const createPostgresSettings = (
  database: Database,
  lateDays: number,
): SettingsStore => ({
  ...createMeters(database),
  ...createCaps(database),
  ...createPrices(database, lateDays),
});

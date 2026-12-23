import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/** Not exported: the server makes the schema itself, so that a login which may not create one can still start. */
const metering = pgSchema("metering");

const bytea = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });
const at = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3 });
const whole = (name: string) => bigint(name, { mode: "number" });

export const meters = metering.table("meters", {
  name: text("name").primaryKey(),
  unit: text("unit").notNull(),
  description: text("description"),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

const meterOf = () =>
  text("meter")
    .notNull()
    .references(() => meters.name);

export const keys = metering.table("keys", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  hash: bytea("hash").notNull().unique(),
  hint: text("hint").notNull(),
  abilities: text("abilities").array().notNull(),
  customer: text("customer"),
  createdAt: at("created_at").notNull().defaultNow(),
  expiresAt: at("expires_at"),
  revokedAt: at("revoked_at"),
});

/** Its meter is not a foreign key: every event has a total, and that one is. */
export const events = metering.table(
  "events",
  {
    customer: text("customer").notNull(),
    id: text("id").notNull(),
    position: whole("position").notNull().generatedAlwaysAsIdentity().unique(),
    meter: text("meter").notNull(),
    quantity: whole("quantity").notNull(),
    occurredAt: at("occurred_at").notNull(),
    receivedAt: at("received_at").notNull().defaultNow(),
    keyId: uuid("key_id").notNull(),
    voidedAt: at("voided_at"),
  },
  (table) => [
    primaryKey({ columns: [table.customer, table.id] }),
    index("events_customer_position").on(table.customer, table.position),
    check("events_quantity", sql`${table.quantity} > 0`),
  ],
);

export const totals = metering.table(
  "totals",
  {
    period: text("period").notNull(),
    start: date("start").notNull(),
    customer: text("customer").notNull(),
    meter: meterOf(),
    quantity: numeric("quantity", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    events: whole("events").notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.period, table.start, table.customer, table.meter],
    }),
    index("totals_customer").on(table.customer, table.period, table.start),
    index("totals_meter").on(table.meter, table.period, table.start),
    check(
      "totals_not_negative",
      sql`${table.quantity} >= 0 and ${table.events} >= 0`,
    ),
  ],
);

export const caps = metering.table(
  "caps",
  {
    id: uuid("id").primaryKey(),
    customer: text("customer"),
    meter: meterOf(),
    period: text("period").notNull(),
    limit: whole("limit"),
    stops: boolean("stops").notNull(),
    alertAt: integer("alert_at").array().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [
    unique("caps_one_each")
      .on(table.meter, table.customer, table.period)
      .nullsNotDistinct(),
  ],
);

export const prices = metering.table(
  "prices",
  {
    id: uuid("id").primaryKey(),
    customer: text("customer"),
    meter: meterOf(),
    fromMonth: date("from_month").notNull(),
    currency: text("currency").notNull(),
    per: whole("per").notNull(),
    tiers: jsonb("tiers").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [
    unique("prices_one_each")
      .on(table.meter, table.customer, table.fromMonth)
      .nullsNotDistinct(),
    check("prices_per", sql`${table.per} > 0`),
  ],
);

export const alerts = metering.table(
  "alerts",
  {
    id: uuid("id").primaryKey(),
    customer: text("customer").notNull(),
    meter: text("meter").notNull(),
    period: text("period").notNull(),
    periodStart: date("period_start").notNull(),
    limit: whole("limit").notNull(),
    threshold: integer("threshold").notNull(),
    used: numeric("used", { precision: 38, scale: 0 }).notNull(),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: at("next_attempt_at").notNull().defaultNow(),
    lastFailure: text("last_failure"),
    createdAt: at("created_at").notNull().defaultNow(),
    deliveredAt: at("delivered_at"),
  },
  (table) => [
    unique("alerts_once").on(
      table.customer,
      table.meter,
      table.period,
      table.periodStart,
      table.limit,
      table.threshold,
    ),
    index("alerts_due")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
  ],
);

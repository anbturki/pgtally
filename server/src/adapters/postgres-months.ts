import { z } from "zod";
import { type CalendarDate, finalAtOf } from "../application/calendar";
import { DATABASE_SCHEMA } from "../constants";
import type { Query } from "./postgres-database";

const clockRow = z.object({ now: z.date() });

/** The moment itself, not the transaction's start: it is read again after waiting for a lock. */
export async function clock(sql: Query): Promise<Date> {
  const [row] = await sql.query("select pg_catalog.clock_timestamp() as now");
  return clockRow.parse(row).now;
}

const keyOf = (monthStart: CalendarDate) =>
  `${DATABASE_SCHEMA}.month.${monthStart}`;

/**
 * Whatever changes a month's usage or prices holds it open to the end of its
 * transaction, and reads the clock after. An export of a final month waits for
 * those, so nothing it has read can change later.
 */
export async function holdOpen(
  sql: Query,
  monthStarts: Iterable<CalendarDate>,
): Promise<void> {
  for (const monthStart of new Set(monthStarts)) {
    await sql.query(
      "select pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))",
      [keyOf(monthStart)],
    );
  }
}

export async function waitForWriters(
  sql: Query,
  monthStart: CalendarDate,
): Promise<void> {
  await sql.query(
    "select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))",
    [keyOf(monthStart)],
  );
}

/** Holds the month open and says whether it is still open to change. */
export async function isHeldOpen(
  sql: Query,
  monthStart: CalendarDate,
  lateDays: number,
): Promise<boolean> {
  await holdOpen(sql, [monthStart]);
  return (await clock(sql)) < finalAtOf(monthStart, lateDays);
}

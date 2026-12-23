import { DATABASE_SCHEMA } from "../constants";
import type { Query } from "./postgres-database";

/** Meters share this many locks, so a request that names many cannot fill the database's lock table. */
const LOCKS = 64;
const GROUP = `hashtext('${DATABASE_SCHEMA}.meter')`;
const lockOf = (meter: string) =>
  `mod(abs(hashtext(${meter})::int8), ${LOCKS})::int4`;

/** Always in this order, so two requests never wait for each other. */
const HOLD = `
  select pg_advisory_xact_lock_shared(${GROUP}, l.lock) from (
    select distinct ${lockOf("n.name")} as lock from unnest($1::text[]) as n (name)
    order by lock
  ) l`;

const TAKE = `select pg_advisory_xact_lock(${GROUP}, ${lockOf("$1::text")})`;

/** For counting: many at once, and none while a meter or its caps are changed. */
export async function holdMeters(
  sql: Query,
  meters: readonly string[],
): Promise<void> {
  await sql.query(HOLD, [meters]);
}

/** For changing a meter or its caps. These locks are given in the order they were asked for, unlike a row's, so steady counting cannot keep a change waiting. */
export async function takeMeter(sql: Query, meter: string): Promise<void> {
  await sql.query(TAKE, [meter]);
}

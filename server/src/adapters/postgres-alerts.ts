import type { AlertAttempt, AlertStore } from "../application/metering-store";
import { ALERT_STATUS, type AlertStatus } from "../constants";
import type { Database } from "./postgres-database";
import { alertRow, placeOf, readPage } from "./postgres-rows";

const COLUMNS = `a.id, a.customer, a.meter, a.period, a.period_start::text as period_start,
  a.threshold, a."limit", a.used::text as used, a.status, a.attempts, a.last_failure,
  a.created_at, a.delivered_at`;

const ALERTS = `
  select ${COLUMNS} from metering.alerts a
  where $1::uuid is null or a.id < $1 order by a.id desc`;

const CLAIM = `
  update metering.alerts a
  set attempts = a.attempts + 1,
    next_attempt_at = now() + $2 * '1 millisecond'::interval
  where a.id in (
    select d.id from metering.alerts d
    where d.status = '${ALERT_STATUS.pending}' and d.next_attempt_at <= now()
    order by d.next_attempt_at limit $1
    for update skip locked)
  returning ${COLUMNS}`;

/** Only the attempt that holds it now may say how it ended. */
const RECORD = `
  update metering.alerts a
  set status = $3, last_failure = $4,
    delivered_at = case when $3 = '${ALERT_STATUS.delivered}' then now() end,
    next_attempt_at = now() + $5 * '1 millisecond'::interval
  where a.id = $1 and a.attempts = $2 and a.status = '${ALERT_STATUS.pending}'`;

function statusAfter({ failure, retryInMs }: AlertAttempt): AlertStatus {
  if (failure === null) return ALERT_STATUS.delivered;
  return retryInMs === null ? ALERT_STATUS.failed : ALERT_STATUS.pending;
}

export function createPostgresAlerts(database: Database): AlertStore {
  return {
    alerts: (page) =>
      readPage(
        database,
        { text: ALERTS, values: placeOf(page, 1) },
        { schema: alertRow, limit: page.limit, position: ["id"] },
      ),
    async claimAlerts(limit, holdMs) {
      const rows = await database.query(CLAIM, [limit, holdMs]);
      return rows.map((row) => alertRow.parse(row));
    },
    async recordAlert({ id, attempts }, attempt) {
      await database.query(RECORD, [
        id,
        attempts,
        statusAfter(attempt),
        attempt.failure,
        attempt.retryInMs ?? 0,
      ]);
    },
  };
}

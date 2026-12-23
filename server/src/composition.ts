import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createAlertWebhook } from "./adapters/alert-webhook";
import { createAdminKeyCheck, hashOf, newAppKey } from "./adapters/api-keys";
import { createDatabase } from "./adapters/postgres-database";
import { setUpDatabase } from "./adapters/postgres-setup";
import { createPostgresStore } from "./adapters/postgres-store";
import { createAdmin } from "./application/admin";
import { startAlerting } from "./application/alerting";
import { createInvoices } from "./application/invoices";
import { createKeyGate } from "./application/key-gate";
import type { MeteringStore } from "./application/metering-store";
import type { ServerConfig } from "./env";
import { createCallers } from "./http/callers";
import { createHandler } from "./http/handler";
import { failureOf, type Logger } from "./logger";

const MIGRATIONS = join(import.meta.dir, "../migrations");
const CONNECT_TIMEOUT_MS = 10_000;
const STATEMENT_TIMEOUT_MS = 30_000;
/** The share of the connections one key may hold. */
const KEY_SHARE = 3;
const REQUESTS_PER_KEY = 100;
const ALERT_POLL_MS = 5_000;
const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
/** About a day in all. */
const ALERT_RETRY_DELAYS_MS = [
  5 * SECOND_MS,
  30 * SECOND_MS,
  2 * MINUTE_MS,
  10 * MINUTE_MS,
  HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
] as const;

async function databaseOf(config: ServerConfig, logger: Logger) {
  const caFile = config.DATABASE_CA_FILE;
  return createDatabase({
    url: config.DATABASE_URL,
    poolSize: config.DATABASE_POOL_SIZE,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    statementTimeoutMs: STATEMENT_TIMEOUT_MS,
    ca: caFile === undefined ? null : await readFile(caFile, "utf8"),
    plaintextHosts: config.DATABASE_PLAINTEXT_HOSTS,
    onError: (error) =>
      logger.error(failureOf(error), "idle database connection failed"),
  });
}

function alertingOf(
  { webhook }: ServerConfig,
  store: MeteringStore,
  logger: Logger,
) {
  if (webhook === null) return null;
  return startAlerting({
    store,
    send: createAlertWebhook(webhook),
    pollMs: ALERT_POLL_MS,
    retryDelaysMs: ALERT_RETRY_DELAYS_MS,
    onFailed: ({ id, attempts }, failure, isLast) =>
      logger.warn(
        { alertId: id, attempts, failure, isLast },
        "alert not delivered",
      ),
    onError: (error) => logger.error(failureOf(error), "alerting failed"),
  });
}

/** Sets the database up, starts sending alerts and answers the handler; the only place adapters are chosen. */
export async function startServer(config: ServerConfig, logger: Logger) {
  const database = await databaseOf(config, logger);
  const { isSuperuser } = await setUpDatabase(database, MIGRATIONS);
  if (isSuperuser) {
    logger.warn("the database login is a superuser: use a role of its own");
  }
  const store = createPostgresStore(database, {
    lateDays: config.LATE_DAYS,
    hasWebhook: config.webhook !== null,
    onAlert: () => alerting?.wake(),
  });
  const alerting = alertingOf(config, store, logger);
  const newId = () => Bun.randomUUIDv7();

  return {
    handle: createHandler({
      logger,
      store,
      invoices: createInvoices({
        store,
        onCutOff: (error) => logger.error(failureOf(error), "export cut off"),
      }),
      admin: createAdmin({ store, newId, newKey: newAppKey }),
      gate: createKeyGate({
        parallel: Math.ceil(config.DATABASE_POOL_SIZE / KEY_SHARE),
        inProgress: REQUESTS_PER_KEY,
      }),
      callers: createCallers({
        store,
        hashOf,
        isAdminKey: createAdminKeyCheck(config.ADMIN_KEY),
      }),
    }),
    /** Finishes the alerts being sent, and the requests until `answered`. */
    async close(answered: Promise<unknown>): Promise<void> {
      await Promise.all([alerting?.stop(), answered]);
      await database.close();
    },
  };
}

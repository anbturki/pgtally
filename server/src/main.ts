import { startServer } from "./composition";
import { loadConfig } from "./env";
import { errorResponse } from "./http/error-response";
import { createLogger, failureOf } from "./logger";

/** Above every limit of ours: Bun answers a body over its own without our error body. */
const MAX_BODY_BYTES = 2_097_152;

/** Above the longest a statement may take; Bun's own 10 seconds would cut it off. */
const IDLE_TIMEOUT_SECONDS = 120;

const config = loadConfig(process.env);
const logger = createLogger(config.LOG_LEVEL);
const app = await startServer(config, logger).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : undefined;
  logger.fatal({ ...failureOf(error), message }, "could not start");
  process.exit(1);
});

const server = Bun.serve({
  port: config.PORT,
  maxRequestBodySize: MAX_BODY_BYTES,
  idleTimeout: IDLE_TIMEOUT_SECONDS,
  fetch: app.handle,
  error: (error) => errorResponse(logger, error),
});
logger.info({ port: server.port }, "listening");

/** An alert cut short here is sent again by the next server to start. */
async function shutDown(): Promise<void> {
  const finished = app.close(server.stop());
  await Promise.race([finished, Bun.sleep(config.SHUTDOWN_TIMEOUT_MS)]);
  process.exit(0);
}

process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);

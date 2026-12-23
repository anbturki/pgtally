import type { MeteringStore } from "../application/metering-store";
import { createPostgresAlerts } from "./postgres-alerts";
import type { Database } from "./postgres-database";
import { createPostgresKeys } from "./postgres-keys";
import {
  createPostgresRecording,
  type RecordingSettings,
} from "./postgres-recording";
import { createPostgresSettings } from "./postgres-settings";
import { createPostgresUsage } from "./postgres-usage";

export function createPostgresStore(
  database: Database,
  settings: RecordingSettings,
): MeteringStore {
  return {
    ...createPostgresRecording(database, settings),
    ...createPostgresUsage(database, settings.lateDays),
    ...createPostgresSettings(database, settings.lateDays),
    ...createPostgresKeys(database),
    ...createPostgresAlerts(database),
    isReady: () =>
      database.query("select 1 from metering.migrations limit 1").then(
        () => true,
        () => false,
      ),
  };
}

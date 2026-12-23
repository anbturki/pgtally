import type { Alert } from "../../../client/src/types";
import type { AlertStore } from "./metering-store";

export interface AlertingDeps {
  readonly store: Pick<AlertStore, "claimAlerts" | "recordAlert">;
  /** Resolves to `null` when it was delivered, or to why it was not. */
  readonly send: (alert: Alert) => Promise<string | null>;
  readonly onFailed: (alert: Alert, failure: string, isLast: boolean) => void;
  readonly onError: (error: unknown) => void;
  readonly pollMs: number;
  /** How long to wait after each failed attempt; after the last one it is given up. */
  readonly retryDelaysMs: readonly number[];
}

const PARALLEL = 10;
/** Longer than an attempt can take, so an alert is not sent by two servers at once. */
const HOLD_MS = 60_000;

/** A wait that can be ended early. */
function createRest() {
  let end = () => {};
  return {
    begin(ms: number): Promise<void> {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, ms);
      end = () => {
        clearTimeout(timer);
        resolve();
      };
      return promise;
    },
    end: () => end(),
  };
}

/** Sends due alerts until it is stopped. A receiver may get one twice, never none while attempts are left. */
export function startAlerting(deps: AlertingDeps) {
  const { store, send, onFailed, onError, pollMs, retryDelaysMs } = deps;
  const rest = createRest();
  let isStopping = false;

  async function attempt(alert: Alert): Promise<void> {
    const failure = await send(alert);
    const retryInMs = retryDelaysMs[alert.attempts - 1] ?? null;
    if (failure !== null) onFailed(alert, failure, retryInMs === null);
    await store.recordAlert(alert, { failure, retryInMs });
  }

  /** Whether more may be due already. */
  async function sendDue(): Promise<boolean> {
    try {
      const due = await store.claimAlerts(PARALLEL, HOLD_MS);
      await Promise.all(due.map((alert) => attempt(alert).catch(onError)));
      return due.length === PARALLEL;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  async function run(): Promise<void> {
    while (!isStopping) {
      /** Begun before the due ones are read, so an alert added meanwhile ends it. */
      const rested = rest.begin(pollMs);
      if (await sendDue()) rest.end();
      await rested;
    }
  }

  const loop = run();
  return {
    wake: rest.end,
    async stop(): Promise<void> {
      isStopping = true;
      rest.end();
      await loop;
    },
  };
}

import type { MeteringClient } from "./client.js";
import {
  EVENT_OUTCOME,
  type EventOutcome,
  MAX_EVENTS_PER_REQUEST,
} from "./closed-sets.js";
import type { ErrorCode } from "./error-codes.js";
import { MeteringError } from "./http.js";
import {
  CUSTOMER_FORMAT,
  METER_NAME_FORMAT,
  type TextFormat,
} from "./text-formats.js";
import type { UsageEvent } from "./types.js";

const MS_PER_MINUTE = 60_000;
const DEFAULT_MAX_WAITING = 100_000;

/** `refused`: the server does not take this event at all. `too_many_waiting`: it was dropped to make room, and may still have been counted if an answer was lost before. */
export type LostReason =
  | Exclude<EventOutcome, "counted" | "duplicate">
  | "refused"
  | "too_many_waiting";

export interface TallySettings {
  readonly client: Pick<MeteringClient, "recordAll">;
  /** Hears of each event that is given up. */
  readonly onLost: (event: UsageEvent, why: LostReason) => void;
  /** Events kept while the server cannot be reached; past it the oldest are lost. The default is 100,000. */
  readonly maxWaiting?: number;
}

export interface TallyCount {
  readonly customer: string;
  readonly meter: string;
  readonly quantity: number;
}

/** The refusals of a whole request that are about one event in it. */
const ABOUT_ONE_EVENT: readonly (ErrorCode | string)[] = [
  "invalid_request",
  "customer_not_allowed",
];

/** Which event of the request a refusal is about, or `null`. */
function refusedIndex(error: unknown): number | null {
  if (!(error instanceof MeteringError)) return null;
  if (!ABOUT_ONE_EVENT.includes(error.code)) return null;
  const index = /^events\.(\d+)(\.|$)/.exec(error.param ?? "")?.[1];
  return index === undefined ? null : Number(index);
}

function requireFormat(name: string, text: string, format: TextFormat): void {
  const isValid = text.length <= format.maxLength && format.pattern.test(text);
  if (!isValid)
    throw new RangeError(`\`${name}\` is not valid: ${format.hint}`);
}

/** One value the server would refuse holds up the rest of its request, so it is refused here. */
function requireValid({ customer, meter, quantity }: TallyCount): void {
  requireFormat("customer", customer, CUSTOMER_FORMAT);
  requireFormat("meter", meter, METER_NAME_FORMAT);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new RangeError("`quantity` is a whole number above 0");
  }
}

/** Events in the order they came, sent in batches. */
function createQueue({
  client,
  onLost,
  maxWaiting = DEFAULT_MAX_WAITING,
}: TallySettings) {
  let waiting: UsageEvent[] = [];

  function settle(event: UsageEvent, status: EventOutcome): void {
    const isCounted =
      status === EVENT_OUTCOME.counted || status === EVENT_OUTCOME.duplicate;
    if (!isCounted) onLost(event, status);
  }

  /** What fails to be sent keeps its ids for the next time, so nothing is counted twice. */
  async function sendBatch(): Promise<void> {
    const batch = waiting.slice(0, MAX_EVENTS_PER_REQUEST);
    try {
      const results = await client.recordAll(batch);
      waiting = waiting.slice(batch.length);
      batch.forEach((event, index) => {
        settle(event, results[index]?.status ?? EVENT_OUTCOME.counted);
      });
    } catch (error) {
      const refused = batch[refusedIndex(error) ?? -1];
      if (refused === undefined) throw error;
      waiting = waiting.filter((event) => event !== refused);
      onLost(refused, "refused");
    }
  }

  return {
    add: (event: UsageEvent) => void waiting.push(event),
    async send(): Promise<void> {
      const extra = Math.max(waiting.length - maxWaiting, 0);
      for (const event of waiting.splice(0, extra)) {
        onLost(event, "too_many_waiting");
      }
      while (waiting.length > 0) await sendBatch();
    },
  };
}

/**
 * Adds usage up in memory, by customer, meter and minute, and sends the sums
 * when you call `flush`. For meters so busy that an event for each use is too
 * many. A process that ends without a last `flush` loses what it had not sent.
 */
export function createTally(settings: TallySettings) {
  const queue = createQueue(settings);
  const sums = new Map<string, UsageEvent>();
  let running: Promise<void> = Promise.resolve();
  let queued: Promise<void> | null = null;

  function sendAll(): Promise<void> {
    queued = null;
    for (const event of sums.values()) queue.add(event);
    sums.clear();
    const sending = queue.send();
    running = sending.catch(() => {});
    return sending;
  }

  return {
    /** Throws a `RangeError` on a value the server would refuse. */
    count(use: TallyCount): void {
      requireValid(use);
      const { customer, meter, quantity } = use;
      const minute = Math.floor(Date.now() / MS_PER_MINUTE) * MS_PER_MINUTE;
      const key = JSON.stringify([customer, meter, minute]);
      const sum = sums.get(key);
      const added = (sum?.quantity ?? 0) + quantity;
      const isFull = sum !== undefined && !Number.isSafeInteger(added);
      if (isFull) queue.add(sum);
      sums.set(key, {
        id: sum === undefined || isFull ? crypto.randomUUID() : sum.id,
        customer,
        meter,
        quantity: isFull ? quantity : added,
        at: new Date(minute).toISOString(),
      });
    },
    /** Sends everything counted until now, after a flush that is still running. Call it every few seconds, and once before the process ends. Rejects when the server cannot be reached; the next call tries again. */
    flush(): Promise<void> {
      queued ??= running.then(sendAll);
      return queued;
    },
  };
}

export type Tally = ReturnType<typeof createTally>;

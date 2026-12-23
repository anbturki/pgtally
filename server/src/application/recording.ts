import type { AlertFacts, EventResult } from "../../../client/src/types";
import {
  EVENT_OUTCOME,
  type EventOutcome,
  MAX_AHEAD_MS,
  PERIOD,
  PERIODS,
  type Period,
} from "../constants";
import { type CalendarDate, finalAtOf, startOf } from "./calendar";

export interface EventToRecord {
  readonly customer: string;
  readonly id: string;
  readonly meter: string;
  readonly quantity: number;
  /** `null` is the moment the server got it. */
  readonly at: Date | null;
  readonly onlyIfUnderCap: boolean;
}

/** An event with the moment it is counted at. */
export interface TimedEvent extends Omit<EventToRecord, "at"> {
  readonly at: Date;
  readonly isAtGiven: boolean;
}

/** The total an event adds to; each event has one for every period. */
export interface Slot {
  readonly period: Period;
  readonly start: CalendarDate;
  readonly customer: string;
  readonly meter: string;
}

export interface SlotTotal extends Slot {
  readonly quantity: bigint;
}

export interface CapInForce {
  readonly customer: string;
  readonly meter: string;
  readonly period: Period;
  readonly limit: number | null;
  readonly stops: boolean;
  readonly alertAt: readonly number[];
}

export type RecordedEvent = Pick<
  TimedEvent,
  "customer" | "id" | "meter" | "quantity" | "at"
>;

/** Everything read under the locks. */
export interface Facts {
  readonly now: Date;
  readonly lateDays: number;
  readonly meters: ReadonlySet<string>;
  readonly known: readonly RecordedEvent[];
  readonly totals: readonly SlotTotal[];
  readonly caps: readonly CapInForce[];
}

export interface SlotChange extends Slot {
  readonly added: bigint;
  readonly events: number;
}

export interface NewAlert extends AlertFacts {
  /** Only the highest threshold reached is worth a message. */
  readonly isHighest: boolean;
}

export interface Decision {
  readonly results: readonly EventResult[];
  readonly counted: readonly TimedEvent[];
  readonly changes: readonly SlotChange[];
  readonly alerts: readonly NewAlert[];
}

export const slotsOf = ({
  customer,
  meter,
  at,
}: Pick<TimedEvent, "customer" | "meter" | "at">): readonly Slot[] =>
  PERIODS.map((period) => ({
    period,
    start: startOf(period, at),
    customer,
    meter,
  }));

export const slotKey = ({ period, start, customer, meter }: Slot): string =>
  JSON.stringify([period, start, customer, meter]);

const eventKey = ({ customer, id }: Pick<TimedEvent, "customer" | "id">) =>
  JSON.stringify([customer, id]);

const capKey = ({
  customer,
  meter,
  period,
}: Pick<Slot, "customer" | "meter" | "period">) =>
  JSON.stringify([customer, meter, period]);

/** A clock that was never set gives a date like 1970; anything this old is late, and years outside four digits are not read further. */
const EARLIEST = new Date("2000-01-01T00:00:00Z");

/** Why an event's own time keeps it from being counted, or `null`. */
export function timeRefusal(
  at: Date,
  now: Date,
  lateDays: number,
): EventOutcome | null {
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) {
    return EVENT_OUTCOME.too_far_ahead;
  }
  if (at < EARLIEST) return EVENT_OUTCOME.too_late;
  const finalAt = finalAtOf(startOf(PERIOD.month, at), lateDays);
  return now >= finalAt ? EVENT_OUTCOME.too_late : null;
}

/** A repeat without a time is not asked about it. */
function isSameEvent(event: TimedEvent, known: RecordedEvent): boolean {
  const isSameTime =
    !event.isAtGiven || event.at.getTime() === known.at.getTime();
  const isSameUse =
    event.meter === known.meter && event.quantity === known.quantity;
  return isSameUse && isSameTime;
}

const PERCENT = 100n;

function alertsOf(
  slot: Slot,
  used: bigint,
  cap: CapInForce | undefined,
): readonly NewAlert[] {
  const limit = cap?.limit ?? null;
  if (cap === undefined || limit === null) return [];
  const reached = cap.alertAt.filter(
    (threshold) => used * PERCENT >= BigInt(threshold) * BigInt(limit),
  );
  const highest = Math.max(...reached);
  const { customer, meter, period, start } = slot;
  return reached.map((threshold) => ({
    customer,
    meter,
    period,
    period_start: start,
    threshold,
    limit,
    used: String(used),
    isHighest: threshold === highest,
  }));
}

/** The totals as they stand while the events are gone through. */
function createLedger(read: readonly SlotTotal[]) {
  const totals = new Map(read.map((total) => [slotKey(total), total.quantity]));
  const changes = new Map<string, SlotChange>();
  const usedIn = (slot: Slot) => totals.get(slotKey(slot)) ?? 0n;
  return {
    usedIn,
    changes: () => [...changes.values()],
    add(event: TimedEvent): void {
      const added = BigInt(event.quantity);
      for (const slot of slotsOf(event)) {
        const key = slotKey(slot);
        const before = changes.get(key);
        totals.set(key, usedIn(slot) + added);
        changes.set(key, {
          ...slot,
          added: (before?.added ?? 0n) + added,
          events: (before?.events ?? 0) + 1,
        });
      }
    },
  };
}

/** Decides each event in the order given, as if each had come alone. */
export function decide(events: readonly TimedEvent[], facts: Facts): Decision {
  const known = new Map(facts.known.map((event) => [eventKey(event), event]));
  const caps = new Map(facts.caps.map((cap) => [capKey(cap), cap]));
  const ledger = createLedger(facts.totals);
  const counted: TimedEvent[] = [];

  const wouldPassCap = (event: TimedEvent): boolean =>
    slotsOf(event).some((slot) => {
      const cap = caps.get(capKey(slot));
      if (cap === undefined || cap.limit === null || !cap.stops) return false;
      return ledger.usedIn(slot) + BigInt(event.quantity) > BigInt(cap.limit);
    });

  function outcomeOf(event: TimedEvent): EventOutcome {
    const earlier = known.get(eventKey(event));
    if (earlier !== undefined) {
      return isSameEvent(event, earlier)
        ? EVENT_OUTCOME.duplicate
        : EVENT_OUTCOME.conflict;
    }
    if (!facts.meters.has(event.meter)) return EVENT_OUTCOME.meter_not_found;
    const refusal = timeRefusal(event.at, facts.now, facts.lateDays);
    if (refusal !== null) return refusal;
    if (event.onlyIfUnderCap && wouldPassCap(event)) {
      return EVENT_OUTCOME.over_cap;
    }
    known.set(eventKey(event), event);
    counted.push(event);
    ledger.add(event);
    return EVENT_OUTCOME.counted;
  }

  const results = events.map((event) => ({
    id: event.id,
    status: outcomeOf(event),
  }));
  const changes = ledger.changes();
  const alerts = changes.flatMap((slot) =>
    alertsOf(slot, ledger.usedIn(slot), caps.get(capKey(slot))),
  );
  return { results, counted, changes, alerts };
}

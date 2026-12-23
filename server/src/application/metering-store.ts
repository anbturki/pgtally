import type {
  Alert,
  Cap,
  CapCheck,
  EventResult,
  Key,
  Meter,
  Page,
  Price,
  StoredEvent,
  Total,
} from "../../../client/src/types";
import type { Ability, Period } from "../constants";
import type { CalendarDate } from "./calendar";
import type { PricedUsage } from "./pricing";
import type { EventToRecord } from "./recording";

/** What the last page ended with, in the list's own order. */
export type Position = readonly string[];

export interface PageRequest {
  readonly limit: number;
  readonly after: Position | null;
}

export interface UsageFilter {
  readonly customer: string | null;
  readonly meter: string | null;
}

export interface TotalsFilter extends UsageFilter {
  readonly period: Period;
  readonly from: CalendarDate | null;
  readonly to: CalendarDate | null;
}

export interface MonthFilter {
  readonly monthStart: CalendarDate;
  readonly customer: string | null;
}

export interface PricedMonth {
  readonly isFinal: boolean;
  readonly finalAt: Date;
  /** Whole customers, in order. */
  readonly page: Page<PricedUsage>;
}

export interface CallerKey {
  readonly id: string;
  readonly abilities: readonly Ability[];
  readonly customer: string | null;
}

export interface KeyToKeep
  extends Pick<
    Key,
    "id" | "name" | "hint" | "abilities" | "customer" | "expires_at"
  > {
  readonly hash: Uint8Array;
}

export type MeterToKeep = Pick<Meter, "name" | "unit" | "description">;
export type CapToKeep = Omit<Cap, "created_at" | "updated_at">;
export type PriceToKeep = Omit<Price, "created_at" | "updated_at">;

export interface AlertAttempt {
  /** `null` when it was delivered. */
  readonly failure: string | null;
  /** `null` when it is not tried again. */
  readonly retryInMs: number | null;
}

export interface UsageStore {
  /** Counts each event once, or throws with nothing counted. */
  record(
    keyId: string,
    events: readonly EventToRecord[],
  ): Promise<readonly EventResult[]>;
  /** `month_final` when its month can no longer change. */
  voidEvent(
    customer: string,
    id: string,
  ): Promise<StoredEvent | "month_final" | null>;
  /** `null` when there is no such meter. */
  check(
    customer: string,
    meter: string,
    quantity: number,
  ): Promise<CapCheck | null>;
  events(
    page: PageRequest,
    customer: string | null,
  ): Promise<Page<StoredEvent>>;
  totals(page: PageRequest, filter: TotalsFilter): Promise<Page<Total>>;
  /** A page counts customers, not lines. */
  pricedMonth(page: PageRequest, filter: MonthFilter): Promise<PricedMonth>;
}

export interface SettingsStore {
  meter(name: string): Promise<Meter | null>;
  meters(page: PageRequest): Promise<Page<Meter>>;
  /** `in_use` when it would change the unit of what is already counted. */
  saveMeter(meter: MeterToKeep): Promise<Meter | "in_use">;
  deleteMeter(name: string): Promise<"deleted" | "in_use" | "missing">;
  caps(page: PageRequest, filter: UsageFilter): Promise<Page<Cap>>;
  /** `null` when there is no such meter. */
  saveCap(cap: CapToKeep): Promise<Cap | null>;
  deleteCap(id: string): Promise<boolean>;
  prices(page: PageRequest, filter: UsageFilter): Promise<Page<Price>>;
  savePrice(price: PriceToKeep): Promise<Price | "month_final" | null>;
  deletePrice(id: string): Promise<"deleted" | "month_final" | "missing">;
}

export interface KeyStore {
  callerOf(hash: Uint8Array): Promise<CallerKey | null>;
  createKey(key: KeyToKeep): Promise<Key>;
  keys(page: PageRequest): Promise<Page<Key>>;
  revokeKey(id: string): Promise<Key | null>;
}

export interface AlertStore {
  alerts(page: PageRequest): Promise<Page<Alert>>;
  /** Due alerts, held for `holdMs` so no other server sends them meanwhile. */
  claimAlerts(limit: number, holdMs: number): Promise<readonly Alert[]>;
  recordAlert(alert: Alert, attempt: AlertAttempt): Promise<void>;
}

export interface MeteringStore
  extends UsageStore,
    SettingsStore,
    KeyStore,
    AlertStore {
  isReady(): Promise<boolean>;
}

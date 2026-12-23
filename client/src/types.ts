import type {
  Ability,
  ALERT_TYPE,
  AlertStatus,
  EventOutcome,
  Period,
} from "./closed-sets.js";

export interface Page<T> {
  readonly data: readonly T[];
  /** `null` ends the list. */
  readonly next_cursor: string | null;
}

export interface MeterInput {
  /** What one of `quantity` is, such as `request`, `second` or `byte`. */
  readonly unit: string;
  readonly description?: string | null;
}

export interface Meter {
  readonly name: string;
  readonly unit: string;
  readonly description: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface UsageEvent {
  /** Counted once per customer, however often it is sent. */
  readonly id: string;
  /** May be left out with a key made for one customer. */
  readonly customer?: string;
  readonly meter: string;
  /** A whole number above 0. */
  readonly quantity: number;
  /** When it happened, ISO 8601 with an offset. Left out, it is when the server got it. */
  readonly at?: string;
  /** Counts it only when it fits under every cap that stops. Needs the ability `check` too. */
  readonly only_if_under_cap?: boolean;
}

export interface EventResult {
  readonly id: string;
  readonly status: EventOutcome;
}

export interface BlockingCap {
  readonly meter: string;
  readonly period: Period;
  readonly resets_at: string;
}

export interface CapCheck {
  readonly allowed: boolean;
  readonly blocked_by: readonly BlockingCap[];
}

export interface CapInput {
  /** `null` is every customer without a cap of its own for this meter and period. */
  readonly customer: string | null;
  readonly meter: string;
  readonly period: Period;
  /** The most a customer may use in a period. `null` is no limit, to free one customer from the cap for all. */
  readonly limit: number | null;
  /** `false` only alerts. The default is `true`. */
  readonly stops?: boolean;
  /** Percents of the limit, such as `[80, 100]`. */
  readonly alert_at?: readonly number[];
}

export interface Cap extends Required<CapInput> {
  readonly id: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PriceTier {
  /** The last unit of the period this tier covers; `null` in the last tier. */
  readonly up_to: number | null;
  /** The price of `per` units, as text, such as `"0.25"`. */
  readonly amount: string;
}

export interface PriceInput {
  /** `null` is every customer without a price of its own for this meter. */
  readonly customer: string | null;
  readonly meter: string;
  /** The first month it holds for, such as `2026-12`. */
  readonly from_month: string;
  /** An ISO 4217 code, such as `USD`. */
  readonly currency: string;
  /** How many units `amount` buys. The default is 1. */
  readonly per?: number;
  readonly tiers: readonly PriceTier[];
}

export interface Price extends Required<PriceInput> {
  readonly id: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface KeyInput {
  readonly name: string;
  readonly abilities: readonly Ability[];
  /** The only customer it works for; `null` is all of them. */
  readonly customer: string | null;
  readonly expires_at?: string | null;
}

export interface Key {
  readonly id: string;
  readonly name: string;
  /** The key's last characters. */
  readonly hint: string;
  readonly abilities: readonly Ability[];
  readonly customer: string | null;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
}

export interface NewKey extends Key {
  /** Shown this once. */
  readonly key: string;
}

export interface StoredEvent {
  readonly id: string;
  readonly customer: string;
  readonly meter: string;
  readonly quantity: number;
  readonly at: string;
  readonly received_at: string;
  readonly key_id: string;
  readonly voided_at: string | null;
}

export interface Total {
  readonly customer: string;
  readonly meter: string;
  readonly period: Period;
  /** The period's first day. */
  readonly start: string;
  /** Text, since it can pass what a JavaScript number holds exactly. */
  readonly quantity: string;
  readonly events: number;
}

export interface AlertFacts {
  readonly customer: string;
  readonly meter: string;
  readonly period: Period;
  readonly period_start: string;
  /** The percent of the limit that was reached. */
  readonly threshold: number;
  readonly limit: number;
  readonly used: string;
}

export interface Alert extends AlertFacts {
  readonly id: string;
  readonly status: AlertStatus;
  readonly attempts: number;
  /** `timeout`, `unreachable`, or the status it was answered with, such as `http_500`. */
  readonly last_failure: string | null;
  readonly created_at: string;
  readonly delivered_at: string | null;
}

/** The body of an alert's webhook. */
export interface AlertMessage {
  readonly type: typeof ALERT_TYPE;
  readonly timestamp: string;
  readonly data: AlertFacts;
}

export interface InvoiceLine {
  readonly meter: string;
  readonly unit: string;
  readonly quantity: string;
  readonly events: number;
  /** This and what follows are `null` when the meter has no price for the month. */
  readonly currency: string | null;
  /** Rounded once, half up, to the currency's own decimals. */
  readonly amount: string | null;
  readonly per: number | null;
  /** How many units fell in each tier, at its price for `per` units. */
  readonly tiers: readonly InvoiceTier[] | null;
}

export interface InvoiceTier {
  readonly quantity: string;
  readonly amount: string;
}

export interface CustomerInvoice {
  readonly customer: string;
  readonly lines: readonly InvoiceLine[];
  /** The sum of the lines, one for each currency. Lines without a price are in none. */
  readonly totals: readonly {
    readonly currency: string;
    readonly amount: string;
  }[];
  readonly unpriced_lines: number;
}

export interface InvoiceExport extends Page<CustomerInvoice> {
  readonly month: string;
  /** Whether the quantities and amounts can no longer change. */
  readonly final: boolean;
  readonly final_at: string;
}

/** Days and calendar months, both in UTC. */
export const PERIODS = ["day", "month"] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD = {
  day: "day",
  month: "month",
} as const satisfies Record<Period, Period>;

/** `send` counts usage. `check` asks whether a customer is under its caps, and can work out what is left. */
export const ABILITIES = ["send", "check"] as const;
export type Ability = (typeof ABILITIES)[number];
export const ABILITY = {
  send: "send",
  check: "check",
} as const satisfies Record<Ability, Ability>;

/** What became of one event. Only `counted` changed a total. */
export const EVENT_OUTCOMES = [
  "counted",
  "duplicate",
  "conflict",
  "over_cap",
  "too_late",
  "too_far_ahead",
  "meter_not_found",
] as const;
export type EventOutcome = (typeof EVENT_OUTCOMES)[number];
export const EVENT_OUTCOME = {
  counted: "counted",
  duplicate: "duplicate",
  conflict: "conflict",
  over_cap: "over_cap",
  too_late: "too_late",
  too_far_ahead: "too_far_ahead",
  meter_not_found: "meter_not_found",
} as const satisfies Record<EventOutcome, EventOutcome>;

/** `not_sent`: no webhook was set, or a higher threshold was reached by the same request. */
export const ALERT_STATUSES = [
  "pending",
  "delivered",
  "failed",
  "not_sent",
] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export const ALERT_STATUS = {
  pending: "pending",
  delivered: "delivered",
  failed: "failed",
  not_sent: "not_sent",
} as const satisfies Record<AlertStatus, AlertStatus>;

export const ALERT_TYPE = "usage.threshold_reached";

export const EXPORT_FORMATS = ["json", "csv"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const EXPORT_FORMAT = {
  json: "json",
  csv: "csv",
} as const satisfies Record<ExportFormat, ExportFormat>;

export const MAX_EVENTS_PER_REQUEST = 1_000;

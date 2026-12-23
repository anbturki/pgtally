import { PERIOD, type Period } from "../constants";

const MS_PER_DAY = 86_400_000;
const DATE_LENGTH = "2026-12-24".length;
const MONTH_LENGTH = "2026-12".length;

/** A day or the first day of a month, in UTC, such as `2026-12-01`. */
export type CalendarDate = string;

const dateOf = (at: Date): CalendarDate =>
  at.toISOString().slice(0, DATE_LENGTH);

export const firstDayOf = (month: string): CalendarDate => `${month}-01`;
export const monthOf = (start: CalendarDate): string =>
  start.slice(0, MONTH_LENGTH);

const START_OF: Readonly<Record<Period, (at: Date) => CalendarDate>> = {
  [PERIOD.day]: dateOf,
  [PERIOD.month]: (at) => firstDayOf(at.toISOString().slice(0, MONTH_LENGTH)),
};

export const startOf = (period: Period, at: Date): CalendarDate =>
  START_OF[period](at);

const END_OF: Readonly<Record<Period, (start: Date) => number>> = {
  [PERIOD.day]: (start) => start.getTime() + MS_PER_DAY,
  [PERIOD.month]: (start) =>
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1),
};

/** The first moment after the period. */
export const endOf = (period: Period, start: CalendarDate): Date =>
  new Date(END_OF[period](new Date(`${start}T00:00:00Z`)));

/** From this moment on nothing in the month changes. */
export const finalAtOf = (monthStart: CalendarDate, lateDays: number): Date =>
  new Date(endOf(PERIOD.month, monthStart).getTime() + lateDays * MS_PER_DAY);

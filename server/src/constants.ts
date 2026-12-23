export * from "../../client/src/closed-sets";
export { CURRENCIES, CURRENCY_DECIMALS } from "../../client/src/currencies";

export const DATABASE_SCHEMA = "metering";

export const KEY_PREFIX = "pgt_";
export const KEY_HINT_LENGTH = 4;
export const WEBHOOK_SECRET_PREFIX = "whsec_";

export const PAGE_LIMIT = { default: 20, maximum: 100 } as const;

export const LOOPBACK_HOSTS: readonly string[] = [
  "localhost",
  "127.0.0.1",
  "[::1]",
];

/** How far an app's clock may run ahead of the database's. */
export const MAX_AHEAD_MS = 300_000;

/** Decimals an amount may have. */
export const AMOUNT_DECIMALS = 12;

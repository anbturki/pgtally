import { EXPORT_FORMAT, type Period } from "./closed-sets.js";
import {
  type ClientSettings,
  createSend,
  readJson,
  type Send,
} from "./http.js";
import type {
  Alert,
  Cap,
  CapInput,
  InvoiceExport,
  Key,
  KeyInput,
  Meter,
  MeterInput,
  NewKey,
  Page,
  Price,
  PriceInput,
  StoredEvent,
  Total,
} from "./types.js";

export interface PageQuery {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface UsageFilter {
  readonly customer?: string;
  readonly meter?: string;
}

export interface TotalsQuery extends PageQuery, UsageFilter {
  /** The default is `month`. */
  readonly period?: Period;
  /** The first day, such as `2026-12-01`. */
  readonly from?: string;
  /** The day after the last. */
  readonly to?: string;
}

export interface InvoicesQuery extends PageQuery {
  /** Such as `2026-12`. */
  readonly month: string;
  readonly customer?: string;
}

const ADMIN = "/v1/admin";

const itemOf = (path: string, item: string) =>
  `${ADMIN}${path}/${encodeURIComponent(item)}`;

const listOf =
  <T, Query extends PageQuery = PageQuery>(send: Send, path: string) =>
  (query?: Query): Promise<Page<T>> =>
    readJson(send({ path: `${ADMIN}${path}`, query: { ...query } }));

const removeOf =
  (send: Send, path: string) =>
  async (item: string): Promise<void> => {
    await send({ method: "DELETE", path: itemOf(path, item) });
  };

/** Caps and prices: saving one again for the same customer, meter and period or month replaces it. */
const rulesOf = <Rule, Input>(send: Send, path: string) => ({
  list: listOf<Rule, PageQuery & UsageFilter>(send, path),
  put: (body: Input): Promise<Rule> =>
    readJson(send({ method: "PUT", path: `${ADMIN}${path}`, body })),
  delete: removeOf(send, path),
});

const metersOf = (send: Send) => ({
  list: listOf<Meter>(send, "/meters"),
  get: (name: string): Promise<Meter> =>
    readJson(send({ path: itemOf("/meters", name) })),
  put: (name: string, body: MeterInput): Promise<Meter> =>
    readJson(send({ method: "PUT", path: itemOf("/meters", name), body })),
  /** Only a meter that nothing was ever sent to, with no cap and no price. */
  delete: removeOf(send, "/meters"),
});

const keysOf = (send: Send) => ({
  list: listOf<Key>(send, "/keys"),
  create: (body: KeyInput): Promise<NewKey> =>
    readJson(send({ method: "POST", path: `${ADMIN}/keys`, body })),
  revoke: (id: string): Promise<Key> =>
    readJson(send({ method: "DELETE", path: itemOf("/keys", id) })),
});

const eventsOf = (send: Send) => ({
  list: listOf<StoredEvent, PageQuery & Pick<UsageFilter, "customer">>(
    send,
    "/events",
  ),
  /** Takes an event out of the totals. Its id stays used, so sending it again counts nothing. */
  void: (event: { customer: string; id: string }): Promise<StoredEvent> =>
    readJson(
      send({ method: "POST", path: `${ADMIN}/events/void`, body: event }),
    ),
});

/** Set-up, totals and invoices. `settings.key` is the admin key: keep it on your servers. */
export function createAdminClient(settings: ClientSettings) {
  const send = createSend(settings);
  const invoices = `${ADMIN}/invoices`;
  return {
    meters: metersOf(send),
    caps: rulesOf<Cap, CapInput>(send, "/caps"),
    prices: rulesOf<Price, PriceInput>(send, "/prices"),
    keys: keysOf(send),
    events: eventsOf(send),
    totals: listOf<Total, TotalsQuery>(send, "/totals"),
    alerts: listOf<Alert>(send, "/alerts"),
    /** A month's usage priced, a page of customers at a time. */
    invoices: (query: InvoicesQuery): Promise<InvoiceExport> =>
      readJson(send({ path: invoices, query: { ...query } })),
    /** The whole month as CSV, one line for each customer and meter. */
    async invoicesCsv(query: Omit<InvoicesQuery, keyof PageQuery>) {
      const format = EXPORT_FORMAT.csv;
      const response = await send({
        path: invoices,
        query: { ...query, format },
      });
      return response.text();
    },
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;

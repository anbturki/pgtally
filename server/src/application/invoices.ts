import type { InvoiceExport } from "../../../client/src/types";
import { monthOf } from "./calendar";
import type { MonthFilter, PageRequest, UsageStore } from "./metering-store";
import { invoiceOf, type PricedUsage } from "./pricing";

const CUSTOMERS_PER_READ = 500;

const CSV_COLUMNS = [
  "month",
  "final",
  "customer",
  "meter",
  "unit",
  "quantity",
  "events",
  "currency",
  "amount",
] as const;

/** The names a line holds are checked when they are saved: none has a comma, a quote, or a start a spreadsheet would run. */
const csvLine = (values: readonly unknown[]) =>
  `${values.map((value) => value ?? "").join(",")}\r\n`;

const csvRows = ({ month, data }: InvoiceExport, final: boolean): string =>
  data
    .flatMap(({ customer, lines }) =>
      lines.map(({ meter, unit, quantity, events, currency, amount }) =>
        csvLine([
          month,
          final,
          customer,
          meter,
          unit,
          quantity,
          events,
          currency,
          amount,
        ]),
      ),
    )
    .join("");

export interface InvoicesDeps {
  readonly store: Pick<UsageStore, "pricedMonth">;
  /** Hears of an export that broke off after its answer had begun. */
  readonly onCutOff: (error: unknown) => void;
}

export function createInvoices({ store, onCutOff }: InvoicesDeps) {
  async function read(
    page: PageRequest,
    filter: MonthFilter,
  ): Promise<InvoiceExport> {
    const priced = await store.pricedMonth(page, filter);
    const byCustomer = Map.groupBy(
      priced.page.data,
      ({ customer }: PricedUsage) => customer,
    );
    return {
      month: monthOf(filter.monthStart),
      final: priced.isFinal,
      final_at: priced.finalAt.toISOString(),
      data: [...byCustomer].map(([customer, usage]) =>
        invoiceOf(customer, usage),
      ),
      next_cursor: priced.page.next_cursor,
    };
  }

  async function* csvLines(filter: MonthFilter): AsyncGenerator<string> {
    yield csvLine(CSV_COLUMNS);
    let after: PageRequest["after"] = null;
    /** Final only when it was from the first line on. */
    let final: boolean | null = null;
    do {
      const page: InvoiceExport = await read(
        { limit: CUSTOMERS_PER_READ, after },
        filter,
      );
      final ??= page.final;
      yield csvRows(page, final);
      after = page.next_cursor === null ? null : JSON.parse(page.next_cursor);
    } while (after !== null);
  }

  async function* csv(filter: MonthFilter): AsyncGenerator<string> {
    try {
      yield* csvLines(filter);
    } catch (error) {
      onCutOff(error);
      throw new Error("the export was cut off");
    }
  }

  return { read, csv };
}

export type Invoices = ReturnType<typeof createInvoices>;

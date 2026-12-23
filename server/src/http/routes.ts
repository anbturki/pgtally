import { z } from "zod";
import type { Page, UsageEvent } from "../../../client/src/types";
import type { Admin } from "../application/admin";
import { firstDayOf } from "../application/calendar";
import type { Invoices } from "../application/invoices";
import type { KeyGate } from "../application/key-gate";
import type {
  CallerKey,
  MeteringStore,
  UsageFilter,
} from "../application/metering-store";
import { ABILITY, EXPORT_FORMAT } from "../constants";
import { AppError, found } from "../errors";
import {
  capInputSchema,
  eventsQuerySchema,
  invoicesQuerySchema,
  keyInputSchema,
  meterInputSchema,
  priceInputSchema,
  totalsQuerySchema,
  usageQuerySchema,
  voidInputSchema,
} from "./admin-model";
import { type Callers, requireAbility } from "./callers";
import { cursorOf, jsonBody, pageOf, parsed, queryOf } from "./request-reader";
import {
  customerSchema,
  dateSchema,
  idSchema,
  meterNameSchema,
} from "./shared-model";
import { checkQuerySchema, eventsInputSchema } from "./usage-model";

/** Room for the most events of the longest kind. */
const MAX_EVENTS_BODY_BYTES = 1_048_576;
const MAX_ADMIN_BODY_BYTES = 65_536;
const CREATED = 201;
const NO_CONTENT = 204;

export interface RouteRequest {
  readonly request: Request;
  readonly query: URLSearchParams;
  /** The path's one variable part, decoded, or empty. */
  readonly item: string;
}

type Answer = (call: RouteRequest) => Promise<Response>;
type Method = "GET" | "POST" | "PUT" | "DELETE";

interface Route {
  readonly path: RegExp;
  readonly methods: Partial<Record<Method, Answer>>;
}

export interface RoutesDeps {
  readonly callers: Callers;
  readonly admin: Admin;
  readonly gate: KeyGate;
  readonly invoices: Invoices;
  readonly store: MeteringStore;
}

const noContent = () => new Response(null, { status: NO_CONTENT });

const pageResponse = <T>({ data, next_cursor }: Page<T>) =>
  Response.json({ data, next_cursor: cursorOf(next_cursor) });

const BY_ID = z.tuple([idSchema]);
const BY_METER = z.tuple([meterNameSchema]);
const BY_CUSTOMER = z.tuple([customerSchema]);
const BY_NUMBER = z.tuple([z.string().regex(/^\d{1,18}$/)]);
const BY_TOTAL = z.tuple([dateSchema, customerSchema, meterNameSchema]);

const idOf = (item: string) => parsed(idSchema, item, "id");
const meterNameOf = (item: string) => parsed(meterNameSchema, item, "name");
const adminBody = <Schema extends z.ZodType>(
  { request }: RouteRequest,
  schema: Schema,
) => jsonBody(request, schema, MAX_ADMIN_BODY_BYTES);

function usageFilterOf(query: URLSearchParams): UsageFilter {
  const { customer = null, meter = null } = queryOf(query, usageQuerySchema);
  return { customer, meter };
}

/** Who the usage is for: the key's own customer, or the one named when the key is for all. */
function customerFor(
  key: CallerKey,
  named: string | undefined,
  param: string,
): string {
  const customer = named ?? key.customer;
  if (customer === null) {
    throw new AppError("invalid_request", {
      param,
      detail: `\`${param}\` is needed: this key works for every customer.`,
    });
  }
  if (key.customer !== null && key.customer !== customer) {
    throw new AppError("customer_not_allowed", { param });
  }
  return customer;
}

const toRecord =
  (key: CallerKey) =>
  (
    { id, customer, meter, quantity, at, only_if_under_cap }: UsageEvent,
    index: number,
  ) => ({
    id,
    customer: customerFor(key, customer, `events.${index}.customer`),
    meter,
    quantity,
    at: at === undefined ? null : new Date(at),
    onlyIfUnderCap: only_if_under_cap ?? false,
  });

function appRoutes({ callers, gate, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/events$/,
      methods: {
        POST: async ({ request }) => {
          const key = await callers.key(request, ABILITY.send);
          return gate(key.id, async (turn) => {
            const { events } = await jsonBody(
              request,
              eventsInputSchema,
              MAX_EVENTS_BODY_BYTES,
            );
            /** Its answer tells how close to a cap a customer is, as a check does. */
            const asksAboutCap = events.some(
              (event) => event.only_if_under_cap,
            );
            if (asksAboutCap) requireAbility(key, ABILITY.check);
            const toCount = events.map(toRecord(key));
            const results = await turn(() => store.record(key.id, toCount));
            return Response.json({ results });
          });
        },
      },
    },
    {
      path: /^\/v1\/check$/,
      methods: {
        GET: async ({ request, query }) => {
          const key = await callers.key(request, ABILITY.check);
          const question = queryOf(query, checkQuerySchema);
          const customer = customerFor(key, question.customer, "customer");
          const { meter, quantity } = question;
          const answer = await gate(key.id, (turn) =>
            turn(() => store.check(customer, meter, quantity)),
          );
          return Response.json(found(answer, "meter_not_found"));
        },
      },
    },
  ];
}

function meterRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/meters$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.meters(pageOf(query, BY_METER))),
      },
    },
    {
      path: /^\/v1\/admin\/meters\/([^/]+)$/,
      methods: {
        GET: async ({ item }) => {
          const meter = await store.meter(meterNameOf(item));
          return Response.json(found(meter, "meter_not_found"));
        },
        PUT: async (call) => {
          const name = meterNameOf(call.item);
          const body = await adminBody(call, meterInputSchema);
          return Response.json(await admin.saveMeter(name, body));
        },
        DELETE: async ({ item }) => {
          await admin.deleteMeter(meterNameOf(item));
          return noContent();
        },
      },
    },
  ];
}

function ruleRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/caps$/,
      methods: {
        GET: async ({ query }) => {
          const page = pageOf(query, BY_ID);
          return pageResponse(await store.caps(page, usageFilterOf(query)));
        },
        PUT: async (call) => {
          const body = await adminBody(call, capInputSchema);
          return Response.json(await admin.saveCap(body));
        },
      },
    },
    {
      path: /^\/v1\/admin\/caps\/([^/]+)$/,
      methods: {
        DELETE: async ({ item }) => {
          await admin.deleteCap(idOf(item));
          return noContent();
        },
      },
    },
    {
      path: /^\/v1\/admin\/prices$/,
      methods: {
        GET: async ({ query }) => {
          const page = pageOf(query, BY_ID);
          return pageResponse(await store.prices(page, usageFilterOf(query)));
        },
        PUT: async (call) => {
          const body = await adminBody(call, priceInputSchema);
          return Response.json(await admin.savePrice(body));
        },
      },
    },
    {
      path: /^\/v1\/admin\/prices\/([^/]+)$/,
      methods: {
        DELETE: async ({ item }) => {
          await admin.deletePrice(idOf(item));
          return noContent();
        },
      },
    },
  ];
}

function keyRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/keys$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.keys(pageOf(query, BY_ID))),
        POST: async (call) => {
          const body = await adminBody(call, keyInputSchema);
          const key = await admin.createKey(body);
          return Response.json(key, { status: CREATED });
        },
      },
    },
    {
      path: /^\/v1\/admin\/keys\/([^/]+)$/,
      methods: {
        DELETE: async ({ item }) => {
          const key = await store.revokeKey(idOf(item));
          return Response.json(found(key, "key_not_found"));
        },
      },
    },
  ];
}

function usageRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/events$/,
      methods: {
        GET: async ({ query }) => {
          const { customer = null } = queryOf(query, eventsQuerySchema);
          const page = pageOf(query, BY_NUMBER);
          return pageResponse(await store.events(page, customer));
        },
      },
    },
    {
      path: /^\/v1\/admin\/events\/void$/,
      methods: {
        POST: async (call) => {
          const { customer, id } = await adminBody(call, voidInputSchema);
          return Response.json(await admin.voidEvent(customer, id));
        },
      },
    },
    {
      path: /^\/v1\/admin\/totals$/,
      methods: {
        GET: async ({ query }) => {
          const { period, customer, meter, from, to } = queryOf(
            query,
            totalsQuerySchema,
          );
          const totals = await store.totals(pageOf(query, BY_TOTAL), {
            period,
            customer: customer ?? null,
            meter: meter ?? null,
            from: from ?? null,
            to: to ?? null,
          });
          return pageResponse(totals);
        },
      },
    },
    {
      path: /^\/v1\/admin\/alerts$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.alerts(pageOf(query, BY_ID))),
      },
    },
  ];
}

/** A read that fails on the way breaks the connection off, so a part is not taken for the whole. */
function csvResponse(lines: AsyncGenerator<string>, month: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await lines.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    cancel: async () => void (await lines.return(undefined)),
  });
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="usage-${month}.csv"`,
    },
  });
}

function invoiceRoutes({ invoices }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/invoices$/,
      methods: {
        GET: async ({ query }) => {
          const asked = queryOf(query, invoicesQuerySchema);
          const { month, format, customer = null } = asked;
          const filter = { monthStart: firstDayOf(month), customer };
          if (format === EXPORT_FORMAT.csv) {
            return csvResponse(invoices.csv(filter), month);
          }
          const page = await invoices.read(pageOf(query, BY_CUSTOMER), filter);
          const next_cursor = cursorOf(page.next_cursor);
          return Response.json({ ...page, next_cursor });
        },
      },
    },
  ];
}

/** Every one of these routes, whichever it is, asks for the admin key first. */
function guarded(routes: readonly Route[], callers: Callers): readonly Route[] {
  const behind =
    (answer: Answer): Answer =>
    async (call) => {
      await callers.admin(call.request);
      return answer(call);
    };
  return routes.map(({ path, methods }) => ({
    path,
    methods: Object.fromEntries(
      Object.entries(methods).map(([name, answer]) => [name, behind(answer)]),
    ),
  }));
}

export function createRoutes(deps: RoutesDeps): readonly Route[] {
  const adminRoutes = [
    meterRoutes,
    ruleRoutes,
    keyRoutes,
    usageRoutes,
    invoiceRoutes,
  ].flatMap((routesOf) => routesOf(deps));
  return [...appRoutes(deps), ...guarded(adminRoutes, deps.callers)];
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new AppError("not_found");
  }
}

export function findRoute(
  routes: readonly Route[],
  method: string,
  path: string,
): { readonly answer: Answer; readonly item: string } {
  for (const route of routes) {
    const match = route.path.exec(path);
    if (match === null) continue;
    const answer = Object.entries(route.methods).find(
      ([name]) => name === method,
    )?.[1];
    if (answer === undefined) throw new AppError("method_not_allowed");
    return { answer, item: decoded(match[1] ?? "") };
  }
  throw new AppError("not_found");
}

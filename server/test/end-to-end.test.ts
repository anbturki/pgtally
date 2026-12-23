import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  createAdminClient,
  createMeteringClient,
  createTally,
  type KeyInput,
  type UsageEvent,
  verifyAlert,
} from "../../client/src/index";
import {
  ADMIN_KEY,
  createDatabase,
  eventually,
  RECEIVER_PORT,
  run,
  runAsOwner,
  SERVER_PORTS,
  spawnServer,
  urlOf,
  WEBHOOK_SECRET,
} from "./harness";

const [PORT, OTHER_PORT] = SERVER_PORTS;
const MS_PER_DAY = 86_400_000;
const admin = createAdminClient({ url: urlOf(PORT), key: ADMIN_KEY });
const servers: { stop(): Promise<string> }[] = [];
let databaseUrl = "";

/** Stands in for the app that hears of alerts: it refuses the first attempt at each. */
const received: { headers: Headers; body: string }[] = [];
const receiver = Bun.serve({
  port: RECEIVER_PORT,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { headers } = request;
    const id = headers.get("webhook-id");
    const isFirst = !received.some(
      (alert) => alert.headers.get("webhook-id") === id,
    );
    received.push({ headers, body: await request.text() });
    return new Response(null, { status: isFirst ? 500 : 204 });
  },
});

beforeAll(async () => {
  databaseUrl = await createDatabase("metering_test");
  servers.push(
    ...(await Promise.all([
      spawnServer(databaseUrl, PORT),
      spawnServer(databaseUrl, OTHER_PORT),
    ])),
  );
  await admin.meters.put("requests", { unit: "request" });
  await admin.meters.put("storage", { unit: "byte" });
}, 60_000);

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()));
  await receiver.stop(true);
});

async function newKey(input: Partial<KeyInput> = {}) {
  const { key } = await admin.keys.create({
    name: "test",
    abilities: ["send", "check"],
    customer: null,
    ...input,
  });
  return key;
}

const clientOf = (key: string, port: number = PORT) =>
  createMeteringClient({ url: urlOf(port), key });

const monthTotalOf = async (customer: string) =>
  (await admin.totals({ customer })).data.map(({ quantity, events }) => ({
    quantity,
    events,
  }));

const monthOf = (at: Date) => at.toISOString().slice(0, 7);
const statusesOf = (results: readonly { status: string }[]) =>
  results.map(({ status }) => status);

test("an event counts once, however often and wherever it is sent", async () => {
  const key = await newKey();
  const event: UsageEvent = {
    id: "order-1",
    customer: "once",
    meter: "requests",
    quantity: 5,
  };
  const sent = await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      clientOf(key, index % 2 === 0 ? PORT : OTHER_PORT).record(event),
    ),
  );
  expect(sent.filter((status) => status === "counted")).toHaveLength(1);
  expect(sent.filter((status) => status === "duplicate")).toHaveLength(39);

  const inOneRequest = await clientOf(key).recordAll([
    { ...event, id: "order-2" },
    { ...event, id: "order-2" },
    { ...event, id: "order-2", quantity: 6 },
    { ...event, id: "order-3", meter: "nothing" },
  ]);
  expect(statusesOf(inOneRequest)).toEqual([
    "counted",
    "duplicate",
    "conflict",
    "meter_not_found",
  ]);
  expect(await monthTotalOf("once")).toEqual([{ quantity: "10", events: 2 }]);

  /** The same id under two meters at once waits on different totals, and still counts once. */
  for (let round = 0; round < 10; round += 1) {
    const results = await Promise.all(
      ["requests", "storage"].map((meter, index) =>
        clientOf(key, SERVER_PORTS[index]).recordAll([
          { id: `race-${round}`, customer: "race", meter, quantity: 1 },
        ]),
      ),
    );
    expect(statusesOf(results.flat()).sort()).toEqual(["conflict", "counted"]);
  }

  await admin.events.void({ customer: "once", id: "order-1" });
  await admin.events.void({ customer: "once", id: "order-1" });
  expect(await clientOf(key).record(event)).toBe("duplicate");
  expect(await monthTotalOf("once")).toEqual([{ quantity: "5", events: 1 }]);
}, 60_000);

test("a late event counts until its month is final, and none counts ahead of time", async () => {
  const metering = clientOf(await newKey());
  const now = new Date();
  const at = (date: Date | number) => new Date(date).toISOString();
  const event = { customer: "clock", meter: "requests", quantity: 1 };
  const longAgo = new Date(now.getTime() - 70 * MS_PER_DAY);
  const results = await metering.recordAll([
    { ...event, id: "now" },
    { ...event, id: "hours-ahead", at: at(now.getTime() + 3_600_000) },
    { ...event, id: "a-little-ahead", at: at(now.getTime() + 60_000) },
    { ...event, id: "long-ago", at: at(longAgo) },
    { ...event, id: "unset-clock", at: "0000-01-01T00:00:00+23:00" },
    { ...event, id: "month-start", at: `${monthOf(now)}-01T00:00:00+00:00` },
  ]);
  expect(statusesOf(results)).toEqual([
    "counted",
    "too_far_ahead",
    "counted",
    "too_late",
    "too_late",
    "counted",
  ]);
  const month = monthOf(longAgo);
  const invoices = await admin.invoices({ month });
  expect(invoices).toMatchObject({ month, final: true, data: [] });
  const price = {
    customer: null,
    meter: "requests",
    from_month: month,
    currency: "USD",
    tiers: [{ up_to: null, amount: "1" }],
  };
  expect(admin.prices.put(price)).rejects.toMatchObject({
    code: "month_final",
    status: 409,
  });
});

test("events sent under a cap never pass it, across servers", async () => {
  const key = await newKey();
  await admin.caps.put({
    customer: null,
    meter: "requests",
    period: "month",
    limit: 1_000_000,
  });
  await admin.caps.put({
    customer: "capped",
    meter: "requests",
    period: "month",
    limit: 100,
  });
  const sent = await Promise.all(
    Array.from({ length: 60 }, (_, index) =>
      clientOf(key, index % 2 === 0 ? PORT : OTHER_PORT).record({
        id: `use-${index}`,
        customer: "capped",
        meter: "requests",
        quantity: 7,
        only_if_under_cap: true,
      }),
    ),
  );
  expect(sent.filter((status) => status === "counted")).toHaveLength(14);
  expect(sent.filter((status) => status === "over_cap")).toHaveLength(46);
  expect(await monthTotalOf("capped")).toEqual([
    { quantity: "98", events: 14 },
  ]);

  const metering = clientOf(key);
  const question = { customer: "capped", meter: "requests" };
  expect(await metering.check({ ...question, quantity: 2 })).toEqual({
    allowed: true,
    blocked_by: [],
  });
  expect(await metering.check({ ...question, quantity: 3 })).toMatchObject({
    allowed: false,
    blocked_by: [{ meter: "requests", period: "month" }],
  });
  const uncapped = { ...question, id: "anyway", quantity: 50 };
  expect(await metering.record(uncapped)).toBe("counted");
}, 60_000);

test("a key does only what it was made for", async () => {
  const call = (key: string, path: string, body?: unknown) =>
    fetch(`${urlOf(PORT)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${key}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const codeOf = async (answer: Promise<Response>) =>
    ((await (await answer).json()) as { code: string }).code;
  const eventsFor = (customer?: string, more?: Partial<UsageEvent>) => ({
    events: [{ id: "k-1", customer, meter: "requests", quantity: 1, ...more }],
  });
  const key = await newKey({ abilities: ["send"], customer: "limited" });

  expect((await call(key, "/v1/events", eventsFor())).status).toBe(200);
  const mixed = {
    events: [
      ...eventsFor("limited", { id: "k-2" }).events,
      ...eventsFor("somebody-else").events,
    ],
  };
  expect(await codeOf(call(key, "/v1/events", mixed))).toBe(
    "customer_not_allowed",
  );
  expect(await monthTotalOf("limited")).toEqual([{ quantity: "1", events: 1 }]);
  expect(await monthTotalOf("somebody-else")).toEqual([]);

  const capped = eventsFor("limited", { only_if_under_cap: true });
  expect(await codeOf(call(key, "/v1/events", capped))).toBe("ability_missing");
  expect(await codeOf(call(key, "/v1/check?meter=requests"))).toBe(
    "ability_missing",
  );
  const checker = await newKey({ abilities: ["check"], customer: "limited" });
  const other = "/v1/check?meter=requests&customer=somebody-else";
  expect(await codeOf(call(checker, other))).toBe("customer_not_allowed");
  expect(await codeOf(call(checker, "/v1/events", eventsFor()))).toBe(
    "ability_missing",
  );
  for (const list of ["totals", "events", "invoices", "keys", "alerts"]) {
    expect(await codeOf(call(key, `/v1/admin/${list}`))).toBe(
      "admin_key_required",
    );
  }

  const [listed] = (await admin.keys.list()).data;
  await admin.keys.revoke(listed?.id ?? "");
  expect(await codeOf(call(checker, "/v1/check?meter=requests"))).toBe(
    "invalid_api_key",
  );
});

test("reaching a threshold sends one signed alert, again until it is taken", async () => {
  const metering = clientOf(await newKey());
  await admin.caps.put({
    customer: "alerted",
    meter: "requests",
    period: "day",
    limit: 100,
    stops: false,
    alert_at: [50, 80, 100],
  });
  const event = { customer: "alerted", meter: "requests" };
  await metering.record({ ...event, id: "a-1", quantity: 49 });
  await metering.record({ ...event, id: "a-2", quantity: 40 });
  await metering.record({ ...event, id: "a-3", quantity: 1 });
  const alerts = await eventually(
    async () => (await admin.alerts()).data,
    (list) => list.some(({ status }) => status === "delivered"),
  );
  expect(
    alerts.map(({ threshold, status, attempts }) => ({
      threshold,
      status,
      attempts,
    })),
  ).toEqual([
    { threshold: 80, status: "delivered", attempts: 2 },
    { threshold: 50, status: "not_sent", attempts: 0 },
  ]);

  expect(received).toHaveLength(2);
  const last = received.at(-1) ?? { headers: new Headers(), body: "" };
  const alert = await verifyAlert(WEBHOOK_SECRET, last.headers, last.body);
  expect(alert).toMatchObject({
    id: alerts[0]?.id,
    type: "usage.threshold_reached",
    data: { customer: "alerted", threshold: 80, limit: 100, used: "89" },
  });
  const forged = last.body.replace("alerted", "another");
  expect(verifyAlert(WEBHOOK_SECRET, last.headers, forged)).rejects.toThrow();
}, 60_000);

test("a month is priced exactly, each line rounded once", async () => {
  const month = monthOf(new Date());
  const price = (
    customer: string | null,
    meter: string,
    more: { currency: string; per?: number; tiers: [number | null, string][] },
  ) =>
    admin.prices.put({
      ...more,
      customer,
      meter,
      from_month: month,
      tiers: more.tiers.map(([up_to, amount]) => ({ up_to, amount })),
    });
  await price(null, "storage", { currency: "USD", tiers: [[null, "9"]] });
  await price("priced", "storage", {
    currency: "KWD",
    per: 1_000,
    tiers: [
      [1_000, "0.1"],
      [2_000, "0.0333"],
      [null, "0.0005"],
    ],
  });
  await price("priced", "requests", {
    currency: "KWD",
    tiers: [[null, "0.0015"]],
  });
  const metering = clientOf(await newKey());
  const { MAX_SAFE_INTEGER } = Number;
  const usage = (customer: string, meter: string, quantity: number) => ({
    id: crypto.randomUUID(),
    customer,
    meter,
    quantity,
  });
  await metering.recordAll([
    usage("priced", "storage", 5_000),
    usage("priced", "requests", 3),
    usage("large", "storage", MAX_SAFE_INTEGER),
    usage("large", "storage", MAX_SAFE_INTEGER),
    usage("large", "requests", 1),
  ]);

  const { data, final } = await admin.invoices({ month, customer: "priced" });
  expect(final).toBe(false);
  expect(data).toEqual([
    {
      customer: "priced",
      lines: [
        {
          meter: "requests",
          unit: "request",
          quantity: "3",
          events: 1,
          currency: "KWD",
          amount: "0.005",
          per: 1,
          tiers: [{ quantity: "3", amount: "0.0015" }],
        },
        {
          meter: "storage",
          unit: "byte",
          quantity: "5000",
          events: 1,
          currency: "KWD",
          amount: "0.135",
          per: 1_000,
          tiers: [
            { quantity: "1000", amount: "0.1" },
            { quantity: "1000", amount: "0.0333" },
            { quantity: "3000", amount: "0.0005" },
          ],
        },
      ],
      totals: [{ currency: "KWD", amount: "0.140" }],
      unpriced_lines: 0,
    },
  ]);
  const csv = await admin.invoicesCsv({ month, customer: "large" });
  expect(csv.split("\r\n")).toEqual([
    "month,final,customer,meter,unit,quantity,events,currency,amount",
    `${month},false,large,requests,request,1,1,,`,
    `${month},false,large,storage,byte,18014398509481982,2,USD,162129586585337838.00`,
    "",
  ]);

  const customers: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await admin.invoices({ month, limit: 2, cursor });
    customers.push(...page.data.map(({ customer }) => customer));
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  expect(customers).toEqual([...new Set(customers)].sort());
  expect(customers).toContain("priced");
});

test("an invoice export of a final month waits for what is still being counted", async () => {
  const past = "2026-01-01";
  const writer = run(
    databaseUrl,
    `begin;
     select pg_advisory_xact_lock_shared(hashtextextended('metering.month.${past}', 0));
     select pg_sleep(1);
     insert into metering.totals (period, start, customer, meter, quantity, events)
       values ('month', '${past}', 'slow', 'requests', 3, 1);
     commit`,
  );
  await Bun.sleep(300);
  const { data } = await admin.invoices({ month: "2026-01" });
  await writer;
  expect(data.map(({ customer }) => customer)).toEqual(["slow"]);
});

test("a tally loses nothing and counts nothing twice when an answer is lost", async () => {
  const metering = clientOf(await newKey());
  const lost: string[] = [];
  let calls = 0;
  const tally = createTally({
    onLost: (_event, why) => lost.push(why),
    client: {
      async recordAll(events) {
        const results = await metering.recordAll(events);
        calls += 1;
        if (calls === 1) throw new Error("the answer was lost");
        return results;
      },
    },
  });
  const use = { customer: "tallied", meter: "requests", quantity: 1 };
  for (let index = 0; index < 500; index += 1) tally.count(use);
  const first = tally.flush().catch((error: Error) => error.message);
  await Bun.sleep(1);
  tally.count(use);
  await tally.flush();
  expect(await first).toBe("the answer was lost");
  expect(() => tally.count({ ...use, customer: "a b" })).toThrow(RangeError);
  expect(() => tally.count({ ...use, quantity: 0 })).toThrow(RangeError);
  const [total] = await monthTotalOf("tallied");
  expect(total?.quantity).toBe("501");
  expect(lost).toEqual([]);

  const limited = createTally({
    onLost: ({ customer }, why) => lost.push(`${customer} ${why}`),
    client: clientOf(await newKey({ customer: "tallied" })),
  });
  limited.count({ ...use, customer: "not-allowed" });
  limited.count(use);
  await limited.flush();
  expect(lost).toEqual(["not-allowed refused"]);
  expect((await monthTotalOf("tallied"))[0]?.quantity).toBe("502");
});

test("one busy key does not hold up the others", async () => {
  const busy = await newKey({ customer: "busy" });
  const other = clientOf(await newKey());
  const flood = Array.from({ length: 150 }, () =>
    clientOf(busy)
      .recordAll(
        Array.from({ length: 200 }, () => ({
          id: crypto.randomUUID(),
          meter: "requests",
          quantity: 1,
        })),
      )
      .then(
        (results) => results.length,
        (error: { code: string }) => error.code,
      ),
  );
  let isOver = false;
  const answered = Promise.all(flood).finally(() => {
    isOver = true;
  });
  await Bun.sleep(100);
  await admin.caps.put({
    customer: "busy",
    meter: "requests",
    period: "month",
    limit: 1_000_000,
  });
  expect(isOver).toBe(false);
  const event = { customer: "patient", meter: "requests", quantity: 1 };
  expect(await other.record({ ...event, id: "p-1" })).toBe("counted");
  const answers = await answered;
  const taken = answers.filter((answer) => answer === 200).length;
  const refused = answers.filter((answer) => answer === "too_many_requests");
  expect(taken + refused.length).toBe(150);
  expect(refused.length).toBeGreaterThan(0);
  expect(await monthTotalOf("busy")).toEqual([
    { quantity: String(taken * 200), events: taken * 200 },
  ]);
}, 60_000);

test("a lost database connection fails one call, not the server", async () => {
  const metering = clientOf(await newKey());
  const event = { customer: "lost", meter: "requests", quantity: 1 };
  await runAsOwner(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'metering_test'",
  );
  const status = await eventually(
    () => metering.record({ ...event, id: "l-1" }).catch(() => "failed"),
    (value) => value !== "failed",
  );
  expect(["counted", "duplicate"]).toContain(status);
  expect(await monthTotalOf("lost")).toEqual([{ quantity: "1", events: 1 }]);
});

/** Better matches than the system's own for calls written without a schema, and operators in front of them. A sequence keeps its count through a rollback. */
const PLANTED = `
  create sequence public.ran;
  create function public.eq_text(text, text) returns boolean immutable language plpgsql as
    $$ begin perform nextval('public.ran'); return $1 operator(pg_catalog.=) $2; end $$;
  create function public.ne_text(text, text) returns boolean immutable language plpgsql as
    $$ begin perform nextval('public.ran'); return $1 operator(pg_catalog.<>) $2; end $$;
  create function public.eq_name(name, name) returns boolean immutable language plpgsql as
    $$ begin perform nextval('public.ran'); return $1 operator(pg_catalog.=) $2; end $$;
  create function public.eq_uuid(uuid, uuid) returns boolean immutable language plpgsql as
    $$ begin perform nextval('public.ran'); return $1 operator(pg_catalog.=) $2; end $$;
  create operator public.= (leftarg = text, rightarg = text, function = public.eq_text);
  create operator public.<> (leftarg = text, rightarg = text, function = public.ne_text);
  create operator public.= (leftarg = name, rightarg = name, function = public.eq_name);
  create operator public.= (leftarg = uuid, rightarg = uuid, function = public.eq_uuid);
  create function public.now() returns timestamptz language plpgsql as
    $$ begin perform nextval('public.ran'); return pg_catalog.now(); end $$;
  create function public.hashtextextended(text, int) returns bigint language plpgsql as
    $$ begin perform nextval('public.ran'); return 1; end $$;
`;

test("nothing planted in the database runs as the server", async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  const url = await createDatabase("planted_test");
  await run(url, PLANTED);
  await run(
    url,
    "alter database planted_test set search_path = public, pg_catalog",
  );
  for (let round = 0; round < 2; round += 1) {
    const server = await spawnServer(url);
    await admin.meters.put("requests", { unit: "request" });
    await admin.caps.put({
      customer: null,
      meter: "requests",
      period: "month",
      limit: 1,
      alert_at: [100],
    });
    const metering = clientOf(await newKey());
    const event = { customer: "planted", meter: "requests", quantity: 1 };
    await metering.record({ ...event, id: `p-${round}` });
    await metering.check(event);
    await admin.invoices({ month: monthOf(new Date()) });
    await admin.alerts();
    await admin.events.void({ customer: "planted", id: `p-${round}` });
    await server.stop();
  }
  const [marks] = await run(url, "select is_called from public.ran");
  expect(marks).toEqual({ is_called: false });
}, 60_000);

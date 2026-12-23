# pgtally

The TypeScript client for [pgtally](https://github.com/anbturki/pgtally), a server that counts your customers' usage in your own Postgres. It has no dependencies and runs on Node 22.12 or later and on Bun.

```sh
npm install pgtally@next
```

```ts
import { createMeteringClient, MeteringError } from "pgtally";

const metering = createMeteringClient({
  url: "http://127.0.0.1:3430",
  key: process.env.METERING_KEY ?? "",
});

try {
  const status = await metering.record({
    id: "request-8f2c",
    customer: "acme",
    meter: "requests",
    quantity: 1,
    only_if_under_cap: true,
  });
  if (status === "over_cap") console.log("acme has used up its requests");
} catch (error) {
  if (error instanceof MeteringError) console.error(error.code, error.requestId);
}
```

| Call | What it does |
|---|---|
| `record(event)` | Counts one event and returns `counted`, `duplicate` or `over_cap`. Throws a `MeteringError` when the event was not counted and never will be. |
| `recordAll(events)` | Counts up to 1,000 and returns a result for each, in order. It does not throw for a single event: look at every result. |
| `check({ customer, meter, quantity })` | Whether so much more still fits under the caps |

When a call fails without an answer, send the same events again with the same ids. They still count once.

## Very busy meters

`createTally` adds usage up in memory by customer, meter and minute, and sends the sums:

```ts
import { createTally } from "pgtally";

const tally = createTally({
  client: metering,
  onLost: (event, why) => console.error("usage lost", why, event.meter),
});
setInterval(() => tally.flush().catch(() => {}), 5_000);

tally.count({ customer: "acme", meter: "bytes", quantity: 512 });
```

`count` throws a `RangeError` on a value the server would refuse. Call `flush` once more before the process ends. A process that is killed loses what it had not sent.

## Alerts

`verifyAlert` checks the signature of an alert and reads it. Give it the exact text of the body:

```ts
import { verifyAlert } from "pgtally";

const alert = await verifyAlert(secret, request.headers, await request.text());
console.log(alert.id, alert.data.customer, alert.data.threshold);
```

## Set up

`createAdminClient({ url, key })` takes the admin key and manages `meters`, `caps`, `prices` and `keys`, and reads `totals`, `events`, `alerts` and `invoices`. Keep that key on your servers.

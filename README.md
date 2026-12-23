# pgtally

pgtally counts what your customers use. Your apps send usage events; it counts each one once, adds them up per customer and month in your own Postgres, stops or alerts at the caps you set, and prices the month for your invoices.

Part of Duraton, a family of open source backend modules. It works on its own.

**Status: alpha.** Anything may change between versions.

The project is provided as is. There is no promised support, response time or roadmap.

## What you get

- **Each event counts once.** Every event has an id. Send it again after a timeout, or from two servers at once, and the total changes once.
- **Caps that hold.** Set a limit per customer, meter and day or month. Events sent with `only_if_under_cap` never take a customer past it, even when many arrive at the same moment.
- **Alerts** at the percents you choose, posted to your app with a signature.
- **Prices** per unit, with tiers and a price of its own for a customer. Money is never a floating point number, and the [rounding rule](docs/http-api.md#prices) is one sentence.
- **Months that close.** Three days after a month ends it is final, and its export for invoices never changes again.
- **Keys** for your apps that can only send usage, or only for one customer. They cannot read totals.

It has no payment provider, and it does not make invoices.

## Quickstart

You need Docker, and `curl` to make the calls.

1. Get the code, make the local secrets, and start Postgres, the server and a small app that receives alerts.

   ```sh
   git clone https://github.com/anbturki/pgtally.git && cd pgtally
   docker run --rm postgres:18-alpine sh -c 'hex() { head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n"; }; for name in POSTGRES_PASSWORD METERING_DB_PASSWORD METERING_ADMIN_KEY; do echo "$name=$(hex)"; done; echo "METERING_WEBHOOK_SECRET=whsec_$(head -c 32 /dev/urandom | base64)"' > .env
   docker compose up -d --build --wait
   ```

2. Add a meter, a cap of 10 requests a month that alerts at 80%, a price, and a key for your app.

   ```sh
   . ./.env
   admin() { curl -s "http://127.0.0.1:3430/v1/admin/$2" -X "$1" -H "authorization: Bearer $METERING_ADMIN_KEY" -H 'content-type: application/json' ${3:+-d "$3"}; echo; }

   admin PUT meters/requests '{"unit":"request"}'
   admin PUT caps '{"customer":null,"meter":"requests","period":"month","limit":10,"alert_at":[80]}'
   admin PUT prices '{"customer":null,"meter":"requests","from_month":"'$(date -u +%Y-%m)'","currency":"USD","tiers":[{"up_to":5,"amount":"0.10"},{"up_to":null,"amount":"0.08"}]}'
   METERING_KEY=$(admin POST keys '{"name":"my app","abilities":["send","check"],"customer":null}' | sed 's/.*"key":"\([^"]*\)".*/\1/')
   ```

3. Send usage. The first event is counted and its repeat is not, the second fits, and the third would pass the cap.

   ```sh
   use() { curl -s http://127.0.0.1:3430/v1/events -H "authorization: Bearer $METERING_KEY" -H 'content-type: application/json' -d '{"events":[{"id":"'$1'","customer":"acme","meter":"requests","quantity":'$2',"only_if_under_cap":true}]}'; echo; }

   use order-1 6
   use order-1 6
   use order-2 3
   use order-3 2
   ```

4. See the alert your app got, the total, and the month priced: 5 at 0.10 and 4 at 0.08 are 0.82.

   ```sh
   docker compose logs receiver
   admin GET 'totals?customer=acme'
   curl -s "http://127.0.0.1:3430/v1/admin/invoices?format=csv&month=$(date -u +%Y-%m)" -H "authorization: Bearer $METERING_ADMIN_KEY"
   ```

`docker compose down --volumes` removes everything the quickstart made.

## Use it

The server is the image `ghcr.io/anbturki/pgtally:next`, for amd64 and arm64. [Settings](docs/settings.md) lists its variables and the database it needs. You can run several servers on one database.

From an app, with the [TypeScript client](client/README.md):

```ts
import { createMeteringClient } from "pgtally";

const metering = createMeteringClient({ url: "http://127.0.0.1:3430", key });
const status = await metering.record({
  id: request.id,
  customer: "acme",
  meter: "requests",
  quantity: 1,
  only_if_under_cap: true,
});
if (status === "over_cap") return new Response("limit reached", { status: 429 });
```

The [HTTP API](docs/http-api.md) describes every call and error.

## Before you rely on it

- Keep the server on a private network, or put a proxy with TLS in front. Nothing in it needs to be open to the internet.
- Give each app its own key. If it runs at a customer's side, limit the key to that customer: whoever holds a key can still add usage that never happened.
- Charge only for a month whose export says `final`.
- Do not delete rows from its tables. A deleted event could be counted again.

## Limits

- **One customer's meter is one row at a time.** Requests that count the same customer and meter wait for each other. One key uses at most about a third of a server's database connections, so it cannot hold up the others alone, and gets a `429` past 100 requests in progress. For very busy ones, send many events in a request, or add them up first with the client's [`createTally`](client/README.md#very-busy-meters).
- **Caps count units, not money.** There is no spending cap.
- **Meters add up.** There is no highest value, average or count of distinct users.
- **Periods are the UTC day and the calendar month.** There are no billing months that start on another day.
- **Prices are per unit with tiers.** There are no fixed fees, credits, plans, discounts or taxes.
- **`check` is advice.** Only an event sent with `only_if_under_cap` is held to a cap.
- **Events are kept for ever,** since their ids are what stops a repeat. Plan disk space for it.
- **There is no web interface,** one admin key and one webhook address.

## When to use something else

| If you want | Look at |
|---|---|
| Very large event volumes and other kinds of meters | [OpenMeter](https://github.com/openmeterio/openmeter) |
| Plans, credits, invoices and payments too, self-hosted | [Lago](https://github.com/getlago/lago) or [Flexprice](https://github.com/flexprice/flexprice) |
| Nothing to run, with payments on Stripe | [Stripe Billing](https://docs.stripe.com/billing/subscriptions/usage-based) |
| To slow callers down by the second | A rate limiter in your gateway |

pgtally is for a small install that wants exact counts, caps that hold and a priced month in its own Postgres, and little else.

## Development

You need [Bun](https://bun.sh) 1.4.2 or later and Docker.

```sh
bun install
bun run typecheck
bun run lint
bun run test         # starts and removes its own Postgres; uses ports 3435 to 3438
bun run build        # builds the client into client/dist
bun run migrations   # writes the SQL for a change in server/schema/tables.ts
```

## License

[Apache-2.0](LICENSE).

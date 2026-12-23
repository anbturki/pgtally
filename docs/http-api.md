# HTTP API

Send your key with every call: `Authorization: Bearer <key>`. Bodies and answers are JSON. Days, months and times are in UTC.

## Count usage

`POST /v1/events` with a key that has the ability `send`:

```json
{ "events": [{ "id": "request-8f2c", "customer": "acme", "meter": "requests", "quantity": 1 }] }
```

| Field | |
|---|---|
| `id` | 1 to 200 visible ASCII characters, unique for the customer. Use one your app already has, such as a request id. |
| `customer` | Your own id for the customer: up to 200 letters, digits and `. _ : @ \| / + = -`, starting with a letter or digit. May be left out with a key made for one customer. |
| `meter` | The name of a meter that exists |
| `quantity` | A whole number above 0, at most 9007199254740991 |
| `at` | When it happened, such as `2026-12-24T10:00:00Z`. Kept to the millisecond. Left out, it is when the server got it. |
| `only_if_under_cap` | `true` counts it only if it fits under every cap that stops. The key needs the ability `check` too. |

A request takes 1 to 1,000 events. It answers `200` with a result for each, in the same order:

```json
{ "results": [{ "id": "request-8f2c", "status": "counted" }] }
```

| Status | |
|---|---|
| `counted` | Added to the totals. The only one that changes them. |
| `duplicate` | This event was counted before. A repeat without `at` is compared by meter and quantity only. |
| `conflict` | The id was used for a different event of this customer. Nothing changed. |
| `over_cap` | It did not fit under a cap. It was not kept, so the same id can be sent again later. |
| `too_late` | It happened in a month that is final |
| `too_far_ahead` | It is dated more than 5 minutes in the future |
| `meter_not_found` | There is no meter with this name |

If a value is malformed, or an event is for a customer the key may not write for, the whole request is refused and nothing is counted.

**Send again after a failure.** When a call ends without an answer, or with a `429` or `5xx`, send the same events with the same ids. They count once.

### When a month is final

An event counts in the day and month of its `at`. A month takes late events for `METERING_LATE_DAYS` days after it ends (3 unless set). Then it is final: no event, correction or price can change it, and its invoice export stays the same.

## Check a cap

`GET /v1/check?customer=acme&meter=requests&quantity=1` with a key that has the ability `check`:

```json
{ "allowed": false, "blocked_by": [{ "meter": "requests", "period": "month", "resets_at": "2027-01-01T00:00:00.000Z" }] }
```

It says whether `quantity` more (1 when left out) fits right now. It sets nothing aside: two apps that ask at once can both hear yes.

**What is guaranteed.** Events sent with `only_if_under_cap` never take a total past a cap, however many arrive at once and at however many servers. An event sent without it is always counted, even past a cap. A changed cap holds for every event counted after the change was answered.

## Set up

These calls take the admin key.

### Meters

| Call | |
|---|---|
| `PUT /v1/admin/meters/<name>` | `{"unit", "description"}`. Adds or changes one. The unit cannot change once usage is counted. |
| `GET /v1/admin/meters`, `GET .../<name>` | |
| `DELETE /v1/admin/meters/<name>` | Refused once it has usage, a cap or a price |

A name has small letters, digits and `. _ -`. A meter adds quantities up; there are no other kinds.

### Caps

`PUT /v1/admin/caps` adds a cap, or replaces the one for the same customer, meter and period:

```json
{ "customer": "acme", "meter": "requests", "period": "month", "limit": 10000, "stops": true, "alert_at": [80, 100] }
```

| Field | |
|---|---|
| `customer` | `null` is every customer without a cap of its own for this meter and period |
| `period` | `day` or `month` |
| `limit` | A whole number, or `null` to free a customer from the cap for all |
| `stops` | `false` only alerts. The default is `true`. |
| `alert_at` | Up to 10 percents of the limit, 1 to 1000 |

`GET /v1/admin/caps?customer=&meter=` lists them, and `DELETE /v1/admin/caps/<id>` removes one. A cap counts units, not money.

### Prices

`PUT /v1/admin/prices` adds a price, or replaces the one for the same customer, meter and month:

```json
{
  "customer": null, "meter": "requests", "from_month": "2026-12", "currency": "USD", "per": 1000,
  "tiers": [{ "up_to": 100000, "amount": "0.50" }, { "up_to": null, "amount": "0.40" }]
}
```

| Field | |
|---|---|
| `customer` | `null` is every customer without a price of its own for this meter |
| `from_month` | The first month it holds for, until a later price begins. Refused when that month is final. |
| `currency` | An ISO 4217 code |
| `per` | How many units `amount` buys. The default is 1. |
| `tiers` | Up to 50. Each unit is charged at the price of the tier it falls in, counted from the start of the month. `up_to` is a tier's last unit, and `null` in the last tier. |
| `amount` | Text, never a number, with at most 12 decimals |

`GET /v1/admin/prices?customer=&meter=` lists them. `DELETE /v1/admin/prices/<id>` removes one whose first month is not final.

A customer's own price always comes before the price for all, even an older one. To bring a customer back to the price for all, save that price for the customer.

**Rounding.** Money is never a floating point number. A line (one customer, meter and month) is worked out exactly, then rounded once to the currency's own decimals, half up. With `USD`, 0.125 becomes 0.13. A total is the sum of its rounded lines.

### Keys

`POST /v1/admin/keys` answers the key once, in `key`:

```json
{ "name": "api server", "abilities": ["send", "check"], "customer": null, "expires_at": null }
```

- `send` counts usage and learns nothing about totals. `check` asks about caps, and by asking often can work out how much a customer has used.
- `customer` limits the key to one customer. `null` is all of them.
- No key reads totals: only the admin key does.

`GET /v1/admin/keys` lists them without the key itself. `DELETE /v1/admin/keys/<id>` revokes one at once.

## Read usage

These calls take the admin key.

| Call | |
|---|---|
| `GET /v1/admin/totals` | `customer`, `meter`, `period` (`day` or `month`, the default), `from` (a first day) and `to` (the day after the last). `quantity` is text: it can be larger than a JSON number holds exactly. |
| `GET /v1/admin/events` | Newest first. Takes `customer`. |
| `POST /v1/admin/events/void` | `{"customer", "id"}`. Takes a wrong event out of the totals. Its id stays used. Refused once the month is final. |
| `GET /v1/admin/alerts` | Newest first |

## Export for invoices

`GET /v1/admin/invoices?month=2026-12` answers each customer's lines and totals, a page of customers at a time. Add `customer=acme` for one.

```json
{
  "month": "2026-12", "final": false, "final_at": "2027-01-04T00:00:00.000Z",
  "data": [{
    "customer": "acme",
    "lines": [{
      "meter": "requests", "unit": "request", "quantity": "120000", "events": 98000,
      "currency": "USD", "amount": "58.00", "per": 1000,
      "tiers": [{ "quantity": "100000", "amount": "0.50" }, { "quantity": "20000", "amount": "0.40" }]
    }],
    "totals": [{ "currency": "USD", "amount": "58.00" }],
    "unpriced_lines": 0
  }],
  "next_cursor": null
}
```

- Wait for `final` to be `true` before you charge. Until then amounts can still change.
- A meter without a price has `amount: null`. It is counted in `unpriced_lines`, never as zero.
- `format=csv` answers the whole month as one file, a row for each line. If the server fails on the way, the connection breaks off: check that your download ended without an error.

## Alerts

When a counted event brings a customer to a percent in `alert_at`, one message is posted to `METERING_WEBHOOK_URL`:

```json
{
  "type": "usage.threshold_reached",
  "timestamp": "2026-12-24T10:00:00.000Z",
  "data": { "customer": "acme", "meter": "requests", "period": "month", "period_start": "2026-12-01", "threshold": 80, "limit": 10000, "used": "8000" }
}
```

- The headers `webhook-id`, `webhook-timestamp` and `webhook-signature` follow [Standard Webhooks](https://www.standardwebhooks.com). Check them with `verifyAlert` from the client, or with any library for that standard.
- Answer with a `2xx` within 10 seconds. Anything else, a redirect included, is tried again 7 times over about 19 hours, and then the alert is `failed`.
- An alert can arrive twice, with the same `webhook-id`.
- Each threshold is reached once in a period for the same limit. When one request passes several, only the highest is sent, and the others are listed as `not_sent`.
- A new or changed cap is looked at when the next event is counted.

## Lists

Lists take `limit` (1 to 100, 20 when left out) and `cursor`. They answer `{"data", "next_cursor"}`, and `next_cursor: null` ends the list.

## Errors

Errors follow [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) (`application/problem+json`): `{"status", "code", "detail", "param"}`. Act on `code`. Every answer has an `x-request-id` that is also in the server's log.

| Code | Status | |
|---|---|---|
| `invalid_request` | 400 | A value is missing or wrong. `param` names it. |
| `invalid_api_key` | 401 | The key is missing, unknown, expired or revoked |
| `admin_key_required` | 403 | |
| `app_key_required` | 403 | The admin key does not count or check usage |
| `ability_missing` | 403 | The key lacks `send` or `check` |
| `customer_not_allowed` | 403 | The key is for another customer |
| `meter_not_found`, `cap_not_found`, `price_not_found`, `key_not_found`, `event_not_found`, `not_found` | 404 | |
| `method_not_allowed` | 405 | |
| `request_timeout` | 408 | The body took over 30 seconds |
| `too_many_requests` | 429 | The key has over 100 requests in progress at one server, or this one waited 30 seconds for its turn. Nothing was counted. |
| `in_use` | 409 | The meter has usage, a cap or a price |
| `month_final` | 409 | |
| `request_too_large` | 413 | Over 1 MiB of events, or 64 KiB elsewhere |
| `internal` | 500 | |

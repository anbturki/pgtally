# Settings

The server reads environment variables when it starts. It refuses to start on a bad one and names it.

## Required

| Variable | What it is |
|---|---|
| `METERING_DATABASE_URL` | `postgres://user:password@host:port/database` |
| `METERING_ADMIN_KEY` | The admin key, at least 32 characters. Make one with `openssl rand -hex 32`. |

## Database

Postgres 15 or later. Give the server a login of its own that may create a schema in its database:

```sql
create role metering login password '...';
create database metering owner metering;
```

It keeps everything in the schema `metering`, and makes and updates its tables when it starts. It will not start if another login can add to that schema.

| Variable | Default | What it is |
|---|---|---|
| `METERING_DATABASE_CA_FILE` | the system's | The certificate authority the database is checked against |
| `METERING_DATABASE_PLAINTEXT_HOSTS` | none | Database hosts reached without TLS, for a private network only. The server's own machine never needs TLS. |
| `METERING_DATABASE_POOL_SIZE` | `10` | Connections at most |

`sslmode` in the URL is not read: the connection is always encrypted and checked, except to the hosts above.

## Counting

| Variable | Default | What it is |
|---|---|---|
| `METERING_LATE_DAYS` | `3` | How many days after a month ends its events are still counted, 1 to 28. After that the month is final. |

Give every server on one database the same value. Raising it later opens months again that were final and may have been invoiced.

## Alerts

| Variable | Default | What it is |
|---|---|---|
| `METERING_WEBHOOK_URL` | none | Where alerts are posted. It must be `https://`, except on the server's own machine and the hosts below. |
| `METERING_WEBHOOK_SECRET` | none | Signs them, as [Standard Webhooks](https://www.standardwebhooks.com) describes. Required with a URL. Make one with `echo "whsec_$(openssl rand -base64 32)"`. |
| `METERING_WEBHOOK_PLAINTEXT_HOSTS` | none | Hosts that may be reached with `http://`, for a private network only |

Without a URL, alerts are only listed at `GET /v1/admin/alerts`.

## Server

| Variable | Default | What it is |
|---|---|---|
| `METERING_PORT` | `3430` | The port it listens on |
| `METERING_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal` or `silent` |
| `METERING_SHUTDOWN_TIMEOUT_MS` | `25000` | How long a stop waits for requests and alerts in progress. Give your container a little longer. |

The log is JSON on standard output. It holds no customers, quantities or keys.

`GET /healthz` answers while the server runs, and `GET /readyz` while it reaches its database.

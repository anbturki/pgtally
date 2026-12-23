import { createHmac } from "node:crypto";
import type { Alert, AlertMessage } from "../../../client/src/types";
import { ALERT_TYPE, WEBHOOK_SECRET_PREFIX } from "../constants";

const TIMEOUT_MS = 10_000;
const MS_PER_SECOND = 1_000;

export interface WebhookSettings {
  readonly url: string;
  /** `whsec_` and base64, as standardwebhooks.com writes it. */
  readonly secret: string;
}

/** Resolves to `null` when the receiver took it, or to why it did not. */
export type SendAlert = (alert: Alert) => Promise<string | null>;

const messageOf = (alert: Alert): AlertMessage => ({
  type: ALERT_TYPE,
  timestamp: alert.created_at,
  data: {
    customer: alert.customer,
    meter: alert.meter,
    period: alert.period,
    period_start: alert.period_start,
    threshold: alert.threshold,
    limit: alert.limit,
    used: alert.used,
  },
});

const isTimeout = (error: unknown) =>
  error instanceof Error && error.name === "TimeoutError";

/** Posts an alert signed the Standard Webhooks way. A redirect is not followed: the receiver is the address that was set. */
export function createAlertWebhook({
  url,
  secret,
}: WebhookSettings): SendAlert {
  const key = Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), "base64");
  return async (alert) => {
    const body = JSON.stringify(messageOf(alert));
    const timestamp = Math.floor(Date.now() / MS_PER_SECOND);
    const signature = createHmac("sha256", key)
      .update(`${alert.id}.${timestamp}.${body}`)
      .digest("base64");
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "content-type": "application/json",
          "webhook-id": alert.id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": `v1,${signature}`,
        },
        body,
      });
      await response.body?.cancel().catch(() => {});
      return response.ok ? null : `http_${response.status}`;
    } catch (error) {
      return isTimeout(error) ? "timeout" : "unreachable";
    }
  };
}

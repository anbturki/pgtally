import type { AlertMessage } from "./types.js";

const SECRET_PREFIX = "whsec_";
const SIGNATURE_VERSION = "v1,";
/** The tolerance the Standard Webhooks libraries use. */
const TOLERANCE_SECONDS = 300;
const MS_PER_SECOND = 1_000;

export interface VerifiedAlert extends AlertMessage {
  /** The same for every attempt, so you can skip a repeat. */
  readonly id: string;
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function isSignedWith(
  secret: string,
  signed: string,
  signatures: string,
): Promise<boolean> {
  const keyBytes = bytesOf(secret.replace(SECRET_PREFIX, ""));
  if (keyBytes === null || keyBytes.length === 0) {
    throw new Error("the webhook secret is not valid");
  }
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const { subtle } = crypto;
  const key = await subtle.importKey("raw", keyBytes, algorithm, false, [
    "verify",
  ]);
  const message = new TextEncoder().encode(signed);
  for (const signature of signatures.split(" ")) {
    if (!signature.startsWith(SIGNATURE_VERSION)) continue;
    const given = bytesOf(signature.slice(SIGNATURE_VERSION.length));
    if (given === null) continue;
    if (await subtle.verify("HMAC", key, given, message)) return true;
  }
  return false;
}

/**
 * Checks an alert's signature and age (standardwebhooks.com) and reads it.
 * Give it the body's exact text. Rejects when the alert is not from your server.
 */
export async function verifyAlert(
  secret: string,
  headers: Headers,
  body: string,
): Promise<VerifiedAlert> {
  const id = headers.get("webhook-id") ?? "";
  const timestamp = headers.get("webhook-timestamp") ?? "";
  const signatures = headers.get("webhook-signature") ?? "";
  const age = Math.abs(Date.now() / MS_PER_SECOND - Number(timestamp));
  const isRecent = /^\d+$/.test(timestamp) && age <= TOLERANCE_SECONDS;
  if (!isRecent) throw new Error("the alert's timestamp is missing or too old");

  const signed = `${id}.${timestamp}.${body}`;
  if (!(await isSignedWith(secret, signed, signatures))) {
    throw new Error("the alert's signature is not valid");
  }
  return { ...(JSON.parse(body) as AlertMessage), id };
}

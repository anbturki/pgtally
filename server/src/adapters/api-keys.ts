import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { KEY_PREFIX } from "../constants";

const KEY_BYTES = 32;

/** A key is 256 random bits, so a plain hash cannot be guessed back. */
export const hashOf = (key: string): Uint8Array =>
  createHash("sha256").update(key).digest();

export function newAppKey() {
  const secret = randomBytes(KEY_BYTES).toString("base64url");
  const key = `${KEY_PREFIX}${secret}`;
  return { key, hash: hashOf(key) };
}

export function createAdminKeyCheck(adminKey: string) {
  const expected = hashOf(adminKey);
  return (hash: Uint8Array): boolean => timingSafeEqual(hash, expected);
}

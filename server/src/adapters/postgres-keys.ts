import { z } from "zod";
import type { KeyStore } from "../application/metering-store";
import { ABILITIES } from "../constants";
import type { Database } from "./postgres-database";
import { keyRow, placeOf, readOne, readPage } from "./postgres-rows";

const COLUMNS = `k.id, k.name, k.hint, k.abilities, k.customer,
  k.created_at, k.expires_at, k.revoked_at`;

const CREATE = `
  insert into metering.keys as k (id, name, hash, hint, abilities, customer, expires_at)
  values ($1, $2, $3, $4, $5, $6, $7)
  returning ${COLUMNS}`;

const KEYS = `
  select ${COLUMNS} from metering.keys k
  where $1::uuid is null or k.id < $1 order by k.id desc`;

const REVOKE = `
  update metering.keys k set revoked_at = coalesce(k.revoked_at, now())
  where k.id = $1
  returning ${COLUMNS}`;

const CALLER = `
  select k.id, k.abilities, k.customer from metering.keys k
  where k.hash = $1 and k.revoked_at is null
    and (k.expires_at is null or k.expires_at > now())`;

const callerRow = z.object({
  id: z.string(),
  abilities: z.array(z.enum(ABILITIES)),
  customer: z.string().nullable(),
});

export function createPostgresKeys(database: Database): KeyStore {
  return {
    callerOf: (hash) =>
      readOne(database, callerRow, CALLER, [Buffer.from(hash)]),
    async createKey(key) {
      const [row] = await database.query(CREATE, [
        key.id,
        key.name,
        Buffer.from(key.hash),
        key.hint,
        key.abilities,
        key.customer,
        key.expires_at,
      ]);
      return keyRow.parse(row);
    },
    keys: (page) =>
      readPage(
        database,
        { text: KEYS, values: placeOf(page, 1) },
        { schema: keyRow, limit: page.limit, position: ["id"] },
      ),
    revokeKey: (id) => readOne(database, keyRow, REVOKE, [id]),
  };
}

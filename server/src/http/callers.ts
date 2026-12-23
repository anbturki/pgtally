import type { CallerKey, KeyStore } from "../application/metering-store";
import { type Ability, KEY_PREFIX } from "../constants";
import { AppError } from "../errors";

export interface CallersDeps {
  readonly store: Pick<KeyStore, "callerOf">;
  readonly hashOf: (key: string) => Uint8Array;
  readonly isAdminKey: (hash: Uint8Array) => boolean;
}

const BEARER = /^Bearer +(\S{1,512})$/i;

export function requireAbility(key: CallerKey, ability: Ability): void {
  if (key.abilities.includes(ability)) return;
  throw new AppError("ability_missing", {
    detail: `This key needs the ability \`${ability}\` for this.`,
  });
}

export function createCallers({ store, hashOf, isAdminKey }: CallersDeps) {
  function tokenOf(request: Request): string {
    const token = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
    if (token === undefined) throw new AppError("invalid_api_key");
    return token;
  }

  async function keyOf(token: string): Promise<CallerKey> {
    const key = token.startsWith(KEY_PREFIX)
      ? await store.callerOf(hashOf(token))
      : null;
    if (key === null) throw new AppError("invalid_api_key");
    return key;
  }

  return {
    async key(request: Request, ability: Ability): Promise<CallerKey> {
      const token = tokenOf(request);
      if (isAdminKey(hashOf(token))) throw new AppError("app_key_required");
      const key = await keyOf(token);
      requireAbility(key, ability);
      return key;
    },
    async admin(request: Request): Promise<void> {
      const token = tokenOf(request);
      if (isAdminKey(hashOf(token))) return;
      await keyOf(token);
      throw new AppError("admin_key_required");
    },
  };
}

export type Callers = ReturnType<typeof createCallers>;

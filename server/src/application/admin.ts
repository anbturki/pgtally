import type {
  Cap,
  CapInput,
  Key,
  KeyInput,
  Meter,
  MeterInput,
  NewKey,
  Price,
  PriceInput,
  StoredEvent,
} from "../../../client/src/types";
import { KEY_HINT_LENGTH } from "../constants";
import { AppError, found } from "../errors";
import type { MeteringStore } from "./metering-store";

export interface AdminDeps {
  readonly store: MeteringStore;
  readonly newId: () => string;
  readonly newKey: () => { readonly key: string; readonly hash: Uint8Array };
}

const IN_USE = {
  unit: "This meter has counted usage, so its unit cannot change. Make another meter.",
  delete: "This meter has usage, a cap or a price, so it cannot be deleted.",
} as const;

/** What an admin changes, with each refusal said. */
export function createAdmin({ store, newId, newKey }: AdminDeps) {
  return {
    async saveMeter(name: string, input: MeterInput): Promise<Meter> {
      const { unit, description = null } = input;
      const saved = await store.saveMeter({ name, unit, description });
      if (saved !== "in_use") return saved;
      throw new AppError("in_use", { detail: IN_USE.unit, param: "unit" });
    },
    async deleteMeter(name: string): Promise<void> {
      const outcome = await store.deleteMeter(name);
      if (outcome === "missing") throw new AppError("meter_not_found");
      if (outcome === "in_use") {
        throw new AppError("in_use", { detail: IN_USE.delete });
      }
    },
    async saveCap(input: CapInput): Promise<Cap> {
      const { stops = true, alert_at = [] } = input;
      const alertAt = [...new Set(alert_at)].sort((a, b) => a - b);
      const cap = { ...input, id: newId(), stops, alert_at: alertAt };
      return found(await store.saveCap(cap), "meter_not_found");
    },
    async deleteCap(id: string): Promise<void> {
      if (!(await store.deleteCap(id))) throw new AppError("cap_not_found");
    },
    async savePrice(input: PriceInput): Promise<Price> {
      const price = { ...input, id: newId(), per: input.per ?? 1 };
      const saved = found(await store.savePrice(price), "meter_not_found");
      if (saved !== "month_final") return saved;
      throw new AppError("month_final", { param: "from_month" });
    },
    async deletePrice(id: string): Promise<void> {
      const outcome = await store.deletePrice(id);
      if (outcome === "missing") throw new AppError("price_not_found");
      if (outcome === "month_final") throw new AppError("month_final");
    },
    async createKey(input: KeyInput): Promise<NewKey> {
      const { key, hash } = newKey();
      const { expires_at = null } = input;
      const kept: Key = await store.createKey({
        ...input,
        id: newId(),
        abilities: [...new Set(input.abilities)],
        expires_at:
          expires_at === null ? null : new Date(expires_at).toISOString(),
        hint: key.slice(-KEY_HINT_LENGTH),
        hash,
      });
      return { ...kept, key };
    },
    async voidEvent(customer: string, id: string): Promise<StoredEvent> {
      const event = found(
        await store.voidEvent(customer, id),
        "event_not_found",
      );
      if (event === "month_final") throw new AppError("month_final");
      return event;
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;

import { EVENT_OUTCOME, type EventOutcome } from "./closed-sets.js";
import {
  type ClientSettings,
  createSend,
  MeteringError,
  readJson,
} from "./http.js";
import type { CapCheck, EventResult, UsageEvent } from "./types.js";

export interface CapQuestion {
  /** May be left out with a key made for one customer. */
  readonly customer?: string;
  readonly meter: string;
  /** How much is about to be used. The default is 1. */
  readonly quantity?: number;
}

const ANSWERED_OUTCOMES = [
  EVENT_OUTCOME.counted,
  EVENT_OUTCOME.duplicate,
  EVENT_OUTCOME.over_cap,
] as const;
/** The outcomes `record` returns; it throws on the others. */
export type RecordOutcome = (typeof ANSWERED_OUTCOMES)[number];

const isAnswered = (status: EventOutcome): status is RecordOutcome =>
  ANSWERED_OUTCOMES.some((outcome) => outcome === status);

const LOST_BECAUSE: Readonly<
  Record<Exclude<EventOutcome, RecordOutcome>, string>
> = {
  conflict: "This id was used for a different event of this customer.",
  too_late: "The month this event happened in is final.",
  too_far_ahead: "This event is dated in the future.",
  meter_not_found: "There is no meter with this name.",
};

/** Counts usage and checks caps, with a key made by the admin. */
export function createMeteringClient(settings: ClientSettings) {
  const send = createSend(settings);

  async function post(events: readonly UsageEvent[]) {
    const response = await send({
      method: "POST",
      path: "/v1/events",
      body: { events },
    });
    const { results } = (await response.json()) as {
      results: readonly EventResult[];
    };
    return { response, results };
  }

  return {
    /** Counts one event, or throws when it was not and never will be. `over_cap` comes only with `only_if_under_cap`. */
    async record(event: UsageEvent): Promise<RecordOutcome> {
      const { response, results } = await post([event]);
      const [result] = results;
      if (result === undefined) throw new Error("the server gave no result");
      if (isAnswered(result.status)) return result.status;
      throw new MeteringError(LOST_BECAUSE[result.status], {
        code: result.status,
        status: response.status,
        param: null,
        requestId: response.headers.get("x-request-id"),
      });
    },
    /** Counts up to 1,000 events. Each has its own result, in the order given: look at every one. */
    recordAll: async (
      events: readonly UsageEvent[],
    ): Promise<readonly EventResult[]> => (await post(events)).results,
    /** Whether so much more still fits. Nothing is set aside: see `only_if_under_cap` for a cap that holds. */
    check: (question: CapQuestion): Promise<CapCheck> =>
      readJson(send({ path: "/v1/check", query: { ...question } })),
  };
}

export type MeteringClient = ReturnType<typeof createMeteringClient>;

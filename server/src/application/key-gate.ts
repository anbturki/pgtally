import { AppError } from "../errors";

export interface KeyGateSettings {
  /** How many of a key's requests may use the database at once: a part of the connections, so others always find one. */
  readonly parallel: number;
  /** How many of its requests may be in progress, the waiting ones included. */
  readonly inProgress: number;
}

/** Its caller has likely gone by then. */
const LONGEST_WAIT_MS = 30_000;

interface Lane {
  inProgress: number;
  running: number;
  readonly waiting: (() => void)[];
}

/** Runs one piece of a request's work when its key has a free place. */
export type Turn = <T>(work: () => Promise<T>) => Promise<T>;

/** Requests that count the same usage wait for each other in the database, each holding a connection. This keeps one key from holding them all. */
export function createKeyGate({ parallel, inProgress }: KeyGateSettings) {
  const lanes = new Map<string, Lane>();

  /** Resolves when a place is handed over. */
  function placeIn({ waiting }: Lane): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const take = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1);
      reject(new AppError("too_many_requests"));
    }, LONGEST_WAIT_MS);
    waiting.push(take);
    return promise;
  }

  const turnIn =
    (lane: Lane): Turn =>
    async (work) => {
      if (lane.running >= parallel) await placeIn(lane);
      else lane.running += 1;
      try {
        return await work();
      } finally {
        const next = lane.waiting.shift();
        if (next === undefined) lane.running -= 1;
        else next();
      }
    };

  return async function enter<T>(
    keyId: string,
    answer: (turn: Turn) => Promise<T>,
  ): Promise<T> {
    const lane = lanes.get(keyId) ?? { inProgress: 0, running: 0, waiting: [] };
    if (lane.inProgress >= inProgress) throw new AppError("too_many_requests");
    lanes.set(keyId, lane);
    lane.inProgress += 1;
    try {
      return await answer(turnIn(lane));
    } finally {
      lane.inProgress -= 1;
      if (lane.inProgress === 0) lanes.delete(keyId);
    }
  };
}

export type KeyGate = ReturnType<typeof createKeyGate>;

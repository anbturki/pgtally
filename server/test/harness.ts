import { join } from "node:path";
import { Client } from "pg";

const POSTGRES_PORT = process.env.TEST_POSTGRES_PORT ?? "3437";
const PASSWORD = "test-only";
const START_TIMEOUT_MS = 20_000;

export const SERVER_PORTS = [3435, 3436] as const;
export const RECEIVER_PORT = 3438;
export const urlOf = (port: number) => `http://127.0.0.1:${port}`;
export const ADMIN_KEY = "test-only-admin-key-".padEnd(40, "0");
export const WEBHOOK_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

const databaseUrlOf = (login: string, database: string) =>
  `postgres://${login}:${PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${database}`;

export async function run(
  url: string,
  text: string,
  values: readonly unknown[] = [],
) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, [...values])).rows;
  } finally {
    await client.end();
  }
}

export const runAsOwner = (text: string, values?: readonly unknown[]) =>
  run(databaseUrlOf("postgres", "postgres"), text, values);

/** A database of its own whose login is no superuser. */
export async function createDatabase(name: string): Promise<string> {
  await runAsOwner(`create role ${name} login password '${PASSWORD}'`);
  await runAsOwner(`create database ${name} owner ${name}`);
  return databaseUrlOf(name, name);
}

/** The server as it is shipped, in a process of its own. */
export async function spawnServer(
  databaseUrl: string,
  port: number = SERVER_PORTS[0],
) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "../src/main.ts")], {
    stdout: "pipe",
    stderr: "inherit",
    env: {
      PATH: process.env.PATH,
      METERING_DATABASE_URL: databaseUrl,
      METERING_ADMIN_KEY: ADMIN_KEY,
      METERING_PORT: String(port),
      METERING_WEBHOOK_URL: `${urlOf(RECEIVER_PORT)}/alerts`,
      METERING_WEBHOOK_SECRET: WEBHOOK_SECRET,
    },
  });
  const log = new Response(child.stdout).text();
  const deadline = Date.now() + START_TIMEOUT_MS;
  const isReady = () =>
    fetch(`${urlOf(port)}/readyz`).then(
      (response) => response.ok,
      () => false,
    );
  while (!(await isReady())) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error(`the server did not start\n${await log}`);
    }
    await Bun.sleep(50);
  }
  return {
    /** Stops the server as a container stop does, and gives back its log. */
    async stop(): Promise<string> {
      child.kill("SIGTERM");
      await child.exited;
      return log;
    },
  };
}

export async function eventually<T>(
  read: () => Promise<T>,
  isDone: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    const value = await read();
    if (isDone(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(`still ${JSON.stringify(value)}`);
    }
    await Bun.sleep(100);
  }
}

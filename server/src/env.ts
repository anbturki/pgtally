import { z } from "zod";
import { LOOPBACK_HOSTS, WEBHOOK_SECRET_PREFIX } from "./constants";
import { LOG_LEVELS } from "./logger";
import { ENV_PREFIX } from "./product";

const ADMIN_KEY_MIN_LENGTH = 32;
const DEFAULT_PORT = 3430;
/** What Standard Webhooks asks of a secret, in bytes. */
const SECRET_BYTES = { minimum: 24, maximum: 64 } as const;

const listOf = (text: string): readonly string[] =>
  text
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== "");

const list = z.string().default("").transform(listOf);

function isWebhookSecret(text: string): boolean {
  if (!text.startsWith(WEBHOOK_SECRET_PREFIX)) return false;
  const encoded = text.slice(WEBHOOK_SECRET_PREFIX.length);
  const isBase64 = /^[A-Za-z0-9+/]+={0,2}$/.test(encoded);
  const { length } = Buffer.from(encoded, "base64");
  const isLongEnough =
    length >= SECRET_BYTES.minimum && length <= SECRET_BYTES.maximum;
  return isBase64 && isLongEnough;
}

function whole(fallback: number, minimum: number, maximum: number) {
  return z.coerce.number().int().min(minimum).max(maximum).default(fallback);
}

const variables = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "a postgres:// URL"),
  DATABASE_CA_FILE: z.string().optional(),
  DATABASE_PLAINTEXT_HOSTS: list,
  DATABASE_POOL_SIZE: whole(10, 2, 200),
  ADMIN_KEY: z
    .string()
    .min(ADMIN_KEY_MIN_LENGTH)
    .regex(/^[\x21-\x7e]+$/, "visible ASCII characters only"),
  PORT: whole(DEFAULT_PORT, 1, 65_535),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  LATE_DAYS: whole(3, 1, 28),
  WEBHOOK_URL: z.string().optional(),
  WEBHOOK_SECRET: z
    .string()
    .refine(isWebhookSecret, "whsec_ and 24 to 64 bytes in base64")
    .optional(),
  WEBHOOK_PLAINTEXT_HOSTS: list,
  SHUTDOWN_TIMEOUT_MS: whole(25_000, 0, 600_000),
});

function webhookUrlProblem(
  text: string,
  plaintextHosts: readonly string[],
): string | null {
  const url = URL.parse(text);
  if (url === null) return "a full URL";
  if (url.username !== "" || url.password !== "") {
    return "no user name or password in it";
  }
  const mayBePlain =
    LOOPBACK_HOSTS.includes(url.hostname) ||
    plaintextHosts.includes(url.hostname);
  if (url.protocol === "https:") return null;
  return url.protocol === "http:" && mayBePlain ? null : "an https:// URL";
}

/** The webhook's address and secret, `null` when alerts have nowhere to go. */
const schema = variables.transform(
  ({ WEBHOOK_URL: url, WEBHOOK_SECRET: secret, ...rest }, context) => {
    const refuse = (name: string, message: string) => {
      context.addIssue({ code: "custom", path: [name], message });
      return z.NEVER;
    };
    if (url === undefined && secret === undefined) {
      return { ...rest, webhook: null };
    }
    if (url === undefined) return refuse("WEBHOOK_URL", "needed with a secret");
    if (secret === undefined)
      return refuse("WEBHOOK_SECRET", "needed with a URL");
    const problem = webhookUrlProblem(url, rest.WEBHOOK_PLAINTEXT_HOSTS);
    if (problem !== null) return refuse("WEBHOOK_URL", problem);
    return { ...rest, webhook: { url, secret } };
  },
);

type Variables = Readonly<Record<string, string | undefined>>;

/** The server's variables without their prefix; an empty one counts as not set, as compose files write them. */
function ownVariables(source: Variables): Variables {
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (name.startsWith(ENV_PREFIX) && value) {
      own[name.slice(ENV_PREFIX.length)] = value;
    }
  }
  return own;
}

/** Refuses to start on a bad value, naming the variable and never its value. */
export function loadConfig(source: Variables) {
  const result = schema.safeParse(ownVariables(source));
  if (result.success) return result.data;
  const problems = result.error.issues.map(
    ({ path, message }) => `${ENV_PREFIX}${path.join(".")}: ${message}`,
  );
  throw new Error(`invalid configuration\n${problems.join("\n")}`);
}

export type ServerConfig = ReturnType<typeof loadConfig>;

import { z } from "zod";
import type {
  CapInput,
  KeyInput,
  MeterInput,
  PriceInput,
  PriceTier,
} from "../../../client/src/types";
import {
  ABILITIES,
  AMOUNT_DECIMALS,
  CURRENCIES,
  EXPORT_FORMAT,
  EXPORT_FORMATS,
  PERIOD,
  PERIODS,
} from "../constants";
import {
  customerSchema,
  dateSchema,
  eventIdSchema,
  meterNameSchema,
  momentSchema,
  monthSchema,
  unitSchema,
  wholeSchema,
} from "./shared-model";

const MAX_TEXT_LENGTH = 200;
const MAX_ALERTS = 10;
const MAX_PERCENT = 1_000;
const MAX_TIERS = 50;
const AMOUNT = new RegExp(`^\\d{1,12}(\\.\\d{1,${AMOUNT_DECIMALS}})?$`);

const lineOfText = z
  .string()
  .min(1)
  .max(MAX_TEXT_LENGTH)
  .refine((text) => !/\p{Cc}/u.test(text), "one line of text");

export const meterInputSchema = z.strictObject({
  unit: unitSchema,
  description: lineOfText.nullable().optional(),
}) satisfies z.ZodType<MeterInput>;

export const capInputSchema = z.strictObject({
  customer: customerSchema.nullable(),
  meter: meterNameSchema,
  period: z.enum(PERIODS),
  limit: z.int().nonnegative().nullable(),
  stops: z.boolean().optional(),
  alert_at: z.array(z.int().min(1).max(MAX_PERCENT)).max(MAX_ALERTS).optional(),
}) satisfies z.ZodType<CapInput>;

/** Each tier ends after the one before it, and only the last has no end. */
function areInOrder(tiers: readonly PriceTier[]): boolean {
  const ends = tiers.map(({ up_to }) => up_to ?? Number.POSITIVE_INFINITY);
  const isRising = ends.every((end, index) => end > (ends[index - 1] ?? 0));
  return isRising && tiers.at(-1)?.up_to === null;
}

export const priceInputSchema = z.strictObject({
  customer: customerSchema.nullable(),
  meter: meterNameSchema,
  from_month: monthSchema,
  currency: z.enum(CURRENCIES, "an ISO 4217 code, such as USD"),
  per: wholeSchema.optional(),
  tiers: z
    .array(
      z.strictObject({
        up_to: wholeSchema.nullable(),
        amount: z
          .string()
          .regex(
            AMOUNT,
            `text such as "0.25", with at most ${AMOUNT_DECIMALS} decimals`,
          ),
      }),
    )
    .min(1)
    .max(MAX_TIERS)
    .refine(areInOrder, "`up_to` must rise, and be null in the last tier only"),
}) satisfies z.ZodType<PriceInput>;

export const keyInputSchema = z.strictObject({
  name: lineOfText,
  abilities: z.array(z.enum(ABILITIES)).min(1).max(ABILITIES.length),
  customer: customerSchema.nullable(),
  expires_at: momentSchema.nullable().optional(),
}) satisfies z.ZodType<KeyInput>;

export const voidInputSchema = z.strictObject({
  customer: customerSchema,
  id: eventIdSchema,
});

export const usageQuerySchema = z.object({
  customer: customerSchema.optional(),
  meter: meterNameSchema.optional(),
});

export const eventsQuerySchema = usageQuerySchema.pick({ customer: true });

export const totalsQuerySchema = usageQuerySchema.extend({
  period: z.enum(PERIODS).default(PERIOD.month),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});

export const invoicesQuerySchema = eventsQuerySchema.extend({
  month: monthSchema,
  format: z.enum(EXPORT_FORMATS).default(EXPORT_FORMAT.json),
});

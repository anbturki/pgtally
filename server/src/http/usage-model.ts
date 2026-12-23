import { z } from "zod";
import type { UsageEvent } from "../../../client/src/types";
import { MAX_EVENTS_PER_REQUEST } from "../constants";
import {
  customerSchema,
  eventIdSchema,
  meterNameSchema,
  wholeSchema,
} from "./shared-model";

const eventSchema = z.strictObject({
  id: eventIdSchema,
  customer: customerSchema.optional(),
  meter: meterNameSchema,
  quantity: wholeSchema,
  at: z.iso.datetime({ offset: true }).optional(),
  only_if_under_cap: z.boolean().optional(),
}) satisfies z.ZodType<UsageEvent>;

export const eventsInputSchema = z.strictObject({
  events: z.array(eventSchema).min(1).max(MAX_EVENTS_PER_REQUEST),
});

export const checkQuerySchema = z.object({
  customer: customerSchema.optional(),
  meter: meterNameSchema,
  quantity: z
    .string()
    .regex(/^\d+$/, "a whole number")
    .transform(Number)
    .pipe(wholeSchema)
    .default(1),
});

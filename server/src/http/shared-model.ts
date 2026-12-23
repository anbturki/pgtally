import { z } from "zod";
import {
  CUSTOMER_FORMAT,
  METER_NAME_FORMAT,
  type TextFormat,
} from "../../../client/src/text-formats";

const MAX_UNIT_LENGTH = 100;
const THIS_CENTURY = /^20/;

const textOf = ({ pattern, maxLength, hint }: TextFormat) =>
  z.string().max(maxLength).regex(pattern, hint);

export const customerSchema = textOf(CUSTOMER_FORMAT);
export const meterNameSchema = textOf(METER_NAME_FORMAT);

/** Printed in an export as it is, like the names above. */
export const unitSchema = z
  .string()
  .max(MAX_UNIT_LENGTH)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/,
    "start with a letter or digit, then use letters, digits, spaces and . _ / -",
  );

export const eventIdSchema = z
  .string()
  .max(200)
  .regex(/^[\x21-\x7e]+$/, "use visible ASCII characters without spaces");

export const idSchema = z.uuid();
export const wholeSchema = z.int().positive();
export const monthSchema = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "a month such as 2026-12");
export const dateSchema = z.iso.date().regex(THIS_CENTURY, "a year from 2000");
export const momentSchema = z.iso
  .datetime({ offset: true })
  .regex(THIS_CENTURY, "a year from 2000");

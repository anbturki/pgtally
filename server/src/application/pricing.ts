import type {
  CustomerInvoice,
  InvoiceLine,
  InvoiceTier,
  Price,
} from "../../../client/src/types";
import { AMOUNT_DECIMALS, CURRENCY_DECIMALS } from "../constants";

export interface Usage {
  readonly customer: string;
  readonly meter: string;
  readonly unit: string;
  readonly quantity: string;
  readonly events: number;
}

export type PriceTerms = Pick<Price, "currency" | "per" | "tiers">;

export interface PricedUsage extends Usage {
  readonly price: PriceTerms | null;
}

/** An amount in whole units of its last allowed decimal. */
function scaled(amount: string): bigint {
  const [whole = "", decimals = ""] = amount.split(".");
  return BigInt(whole + decimals.padEnd(AMOUNT_DECIMALS, "0"));
}

function decimalsOf(currency: string): number {
  const decimals = CURRENCY_DECIMALS.get(currency);
  if (decimals === undefined) throw new Error("a stored currency is unknown");
  return decimals;
}

const roundedHalfUp = (value: bigint, divisor: bigint): bigint =>
  (2n * value + divisor) / (2n * divisor);

function amountText(minorUnits: bigint, decimals: number): string {
  if (decimals === 0) return String(minorUnits);
  const digits = String(minorUnits).padStart(decimals + 1, "0");
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

function splitByTier(
  quantity: bigint,
  tiers: PriceTerms["tiers"],
): readonly InvoiceTier[] {
  let covered = 0n;
  return tiers.map(({ up_to, amount }) => {
    const end = up_to === null ? quantity : smaller(BigInt(up_to), quantity);
    const inTier = end > covered ? end - covered : 0n;
    covered += inTier;
    return { quantity: String(inTier), amount };
  });
}

interface PricedLine {
  readonly line: InvoiceLine;
  readonly minorUnits: bigint;
}

/** Exact to the last step, then rounded once. */
function priced({ price, ...usage }: PricedUsage): PricedLine {
  const { meter, unit, quantity, events } = usage;
  const facts = { meter, unit, quantity, events };
  if (price === null) {
    const nothing = { currency: null, amount: null, per: null, tiers: null };
    return { line: { ...facts, ...nothing }, minorUnits: 0n };
  }
  const { currency, per } = price;
  const decimals = decimalsOf(currency);
  const tiers = splitByTier(BigInt(quantity), price.tiers);
  const cost = tiers.reduce(
    (sum, tier) => sum + BigInt(tier.quantity) * scaled(tier.amount),
    0n,
  );
  const minorUnits = roundedHalfUp(
    cost * 10n ** BigInt(decimals),
    BigInt(per) * 10n ** BigInt(AMOUNT_DECIMALS),
  );
  const amount = amountText(minorUnits, decimals);
  return { line: { ...facts, currency, amount, per, tiers }, minorUnits };
}

export function invoiceOf(
  customer: string,
  usage: readonly PricedUsage[],
): CustomerInvoice {
  const lines = usage.map(priced);
  const sums = new Map<string, bigint>();
  for (const { line, minorUnits } of lines) {
    if (line.currency === null) continue;
    sums.set(line.currency, (sums.get(line.currency) ?? 0n) + minorUnits);
  }
  return {
    customer,
    lines: lines.map(({ line }) => line),
    totals: [...sums]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([currency, sum]) => ({
        currency,
        amount: amountText(sum, decimalsOf(currency)),
      })),
    unpriced_lines: lines.filter(({ line }) => line.currency === null).length,
  };
}

import { type Prisma } from '@prisma/client';
// Named import, not default: decimal.js declares `Decimal` as a namespace, a class
// and a function. The default export resolves to the namespace, which cannot be used
// as a type and carries none of the statics (`clone`, `ROUND_HALF_UP`).
import { Decimal } from 'decimal.js';

/**
 * Money arithmetic.
 *
 * Every amount in this application passes through here. The rules it enforces:
 *
 *  1. **No floats, ever.** `0.1 + 0.2 !== 0.3` in IEEE 754, and a commission that is
 *     off by one paisa on a 50 lakh sale is a real conversation with a real person.
 *  2. **Round once, at the end.** Intermediate values keep full precision; only the
 *     final result is quantised to 2 decimal places.
 *  3. **Serialise as strings.** `JSON.stringify` turns a Prisma Decimal into an
 *     object, and turning it into a JS number reintroduces exactly the float problem
 *     this module exists to avoid. The API sends `"5000000.00"`, not `5000000`.
 */

/**
 * A local Decimal constructor rather than the global one. Configuring decimal.js
 * globally would silently change behaviour for any other consumer in the process,
 * including dependencies.
 */
const Money = Decimal.clone({
  precision: 34,
  // Half-up matches how people expect money to round, and how Postgres NUMERIC does.
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -9e15,
  toExpPos: 9e15,
});

/** Taka amounts are stored as NUMERIC(14,2). */
export const MONEY_DECIMAL_PLACES = 2;
/** Largest value NUMERIC(14,2) can hold: 12 integer digits. */
export const MAX_MONEY = new Money('999999999999.99');

export type MoneyInput = string | number | Decimal | Prisma.Decimal | null | undefined;

/**
 * Parses any of the shapes an amount arrives in, returning null for anything that is
 * not a finite number.
 *
 * Two details that matter. Numbers are stringified before parsing — `new Decimal(0.1)`
 * inherits the float's representation error while `new Decimal('0.1')` does not. And
 * decimal.js *throws* on unparseable input rather than yielding NaN, so the
 * constructor is wrapped: callers get a null to check, not an exception to catch.
 */
export function toDecimal(value: MoneyInput): Decimal | null {
  if (value === null || value === undefined || value === '') return null;

  try {
    const decimal = new Money(value.toString());
    return decimal.isFinite() ? decimal : null;
  } catch {
    return null;
  }
}

/** Throwing variant, for places where absence is already ruled out. */
export function requireDecimal(value: MoneyInput, fieldName = 'amount'): Decimal {
  const decimal = toDecimal(value);
  if (decimal === null) {
    throw new Error(`Expected a numeric ${fieldName}, received: ${String(value)}`);
  }
  return decimal;
}

/** Quantises to 2dp for storage or display. */
export function round(value: Decimal): Decimal {
  return value.toDecimalPlaces(MONEY_DECIMAL_PLACES, Decimal.ROUND_HALF_UP);
}

/**
 * The core business calculation: commission = salePrice × rate%.
 *
 * Rounded once, here, at the end. Callers must not pre-round the inputs.
 */
export function calculateCommission(salePrice: MoneyInput, ratePercent: MoneyInput): Decimal {
  const price = requireDecimal(salePrice, 'sale price');
  const rate = requireDecimal(ratePercent, 'commission rate');

  if (price.isNegative()) throw new Error('Sale price cannot be negative');
  if (rate.isNegative()) throw new Error('Commission rate cannot be negative');

  return round(price.times(rate).dividedBy(100));
}

/** Sums a list, skipping nulls. Returns 0 for an empty list rather than null, so
 *  dashboard totals read as "0 Taka earned" instead of "no data". */
export function sum(values: MoneyInput[]): Decimal {
  return values.reduce<Decimal>((total, value) => {
    const decimal = toDecimal(value);
    return decimal ? total.plus(decimal) : total;
  }, new Money(0));
}

/** Percentage change from `previous` to `current`, for the dashboard's month-on-month
 *  cards. Returns null when there is no baseline — showing "+100%" against a zero
 *  previous month would be arithmetically true and completely misleading. */
export function percentChange(current: MoneyInput, previous: MoneyInput): number | null {
  const now = toDecimal(current);
  const before = toDecimal(previous);

  if (!now || !before || before.isZero()) return null;

  return now.minus(before).dividedBy(before).times(100).toDecimalPlaces(1).toNumber();
}

/**
 * Converts to the string form the API sends. Always 2 decimal places, so the client
 * never has to decide whether "5000000" means Taka or paisa.
 */
export function serialize(value: MoneyInput): string | null {
  const decimal = toDecimal(value);
  return decimal ? round(decimal).toFixed(MONEY_DECIMAL_PLACES) : null;
}

/** Prisma accepts a Decimal or a string for NUMERIC columns; strings are unambiguous. */
export function toPrisma(value: MoneyInput): string | null {
  return serialize(value);
}

/** Range check against the column's capacity, so an oversized value fails validation
 *  with a clear message instead of a Postgres overflow error. */
export function isWithinRange(value: Decimal): boolean {
  return value.abs().lessThanOrEqualTo(MAX_MONEY);
}

export { Money };

import { AreaUnit } from '@prisma/client';
// Named import — see the note in money.ts.
import { Decimal } from 'decimal.js';

/**
 * Land area conversion.
 *
 * Property listings in Bangladesh quote size in whichever unit the seller thinks in —
 * katha for city plots, bigha for larger land, decimal (shotangsho) in much of the
 * country, square feet for flats. Records store the original unit and value, and a
 * normalised `areaSqft` alongside, so "show me everything over 3 katha" returns the
 * right rows regardless of how each was entered.
 *
 * The factors are exact by definition, not approximations:
 *   1 katha    = 720 sqft
 *   1 bigha    = 20 katha = 14,400 sqft
 *   1 decimal  = 1/100 acre = 435.6 sqft
 *   1 acre     = 43,560 sqft
 *   1 sq yard  = 9 sqft
 */

const Area = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_UP });

const SQFT_PER_UNIT: Record<AreaUnit, string> = {
  [AreaUnit.SQFT]: '1',
  [AreaUnit.KATHA]: '720',
  [AreaUnit.BIGHA]: '14400',
  [AreaUnit.DECIMAL]: '435.6',
  [AreaUnit.SQ_YARD]: '9',
  [AreaUnit.ACRE]: '43560',
};

/** Stored as NUMERIC(14,2). */
const SQFT_DECIMAL_PLACES = 2;
/** Stored as NUMERIC(12,3) — enough for "0.125 katha" style fractional entries. */
const UNIT_DECIMAL_PLACES = 3;

export type AreaInput = string | number | Decimal | null | undefined;

function parse(value: AreaInput): Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  const decimal = new Area(value.toString());
  return decimal.isFinite() ? decimal : null;
}

/**
 * Normalises an area to square feet. Returns null when there is nothing to convert,
 * so a record without a stated size stores null rather than a misleading zero.
 */
export function toSqft(area: AreaInput, unit: AreaUnit): Decimal | null {
  const value = parse(area);
  if (value === null) return null;
  if (value.isNegative()) throw new Error('Area cannot be negative');

  const factor = new Area(SQFT_PER_UNIT[unit]);
  return value.times(factor).toDecimalPlaces(SQFT_DECIMAL_PLACES, Decimal.ROUND_HALF_UP);
}

/** The inverse, for rendering a stored sqft value in the user's preferred unit. */
export function fromSqft(sqft: AreaInput, unit: AreaUnit): Decimal | null {
  const value = parse(sqft);
  if (value === null) return null;

  const factor = new Area(SQFT_PER_UNIT[unit]);
  return value.dividedBy(factor).toDecimalPlaces(UNIT_DECIMAL_PLACES, Decimal.ROUND_HALF_UP);
}

/** Converts directly between two units, via sqft. */
export function convertArea(
  area: AreaInput,
  fromUnit: AreaUnit,
  toUnit: AreaUnit,
): Decimal | null {
  const sqft = toSqft(area, fromUnit);
  return sqft === null ? null : fromSqft(sqft, toUnit);
}

/** String form for API responses, matching the money module's convention. */
export function serializeSqft(value: Decimal | null): string | null {
  return value === null ? null : value.toFixed(SQFT_DECIMAL_PLACES);
}

/** Unit labels in both languages, so the frontend does not maintain a second copy. */
export const AREA_UNIT_LABELS: Record<AreaUnit, { en: string; bn: string }> = {
  [AreaUnit.KATHA]: { en: 'Katha', bn: 'কাঠা' },
  [AreaUnit.BIGHA]: { en: 'Bigha', bn: 'বিঘা' },
  [AreaUnit.DECIMAL]: { en: 'Decimal', bn: 'শতাংশ' },
  [AreaUnit.SQFT]: { en: 'Sq ft', bn: 'বর্গফুট' },
  [AreaUnit.SQ_YARD]: { en: 'Sq yard', bn: 'বর্গগজ' },
  [AreaUnit.ACRE]: { en: 'Acre', bn: 'একর' },
};

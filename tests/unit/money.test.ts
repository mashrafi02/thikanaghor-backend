import { describe, expect, it } from 'vitest';
import {
  calculateCommission,
  isWithinRange,
  MAX_MONEY,
  percentChange,
  round,
  serialize,
  sum,
  toDecimal,
} from '../../src/utils/money.js';

describe('toDecimal', () => {
  it('parses strings, numbers and nothing', () => {
    expect(toDecimal('1234.56')?.toFixed(2)).toBe('1234.56');
    expect(toDecimal(1234.56)?.toFixed(2)).toBe('1234.56');
    expect(toDecimal(null)).toBeNull();
    expect(toDecimal(undefined)).toBeNull();
    expect(toDecimal('')).toBeNull();
  });

  it('returns null for non-numeric input rather than NaN', () => {
    expect(toDecimal('abc')).toBeNull();
    expect(toDecimal(Number.NaN)).toBeNull();
    expect(toDecimal(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('does not inherit float error from a number input', () => {
    // The whole reason this module exists: 0.1 + 0.2 === 0.30000000000000004
    const total = toDecimal(0.1)!.plus(toDecimal(0.2)!);
    expect(total.toFixed(2)).toBe('0.30');
    expect(total.equals(toDecimal('0.3')!)).toBe(true);
  });
});

describe('calculateCommission', () => {
  it('computes a straightforward percentage', () => {
    // 50 lakh at 2% = 1 lakh
    expect(calculateCommission('5000000', '2.00').toFixed(2)).toBe('100000.00');
    expect(calculateCommission('1000000', '2.5').toFixed(2)).toBe('25000.00');
    expect(calculateCommission('12500000', '1.75').toFixed(2)).toBe('218750.00');
  });

  it('rounds half-up at the paisa, once, at the end', () => {
    // 1,234,567 × 1.5% = 18,518.505 → 18,518.51
    expect(calculateCommission('1234567', '1.5').toFixed(2)).toBe('18518.51');
    // 333.33 × 3.33% = 11.0998... → 11.10
    expect(calculateCommission('333.33', '3.33').toFixed(2)).toBe('11.10');
  });

  it('handles zero rate and zero price', () => {
    expect(calculateCommission('5000000', '0').toFixed(2)).toBe('0.00');
    expect(calculateCommission('0', '2.5').toFixed(2)).toBe('0.00');
  });

  it('is exact on values where float arithmetic is not', () => {
    // 0.1% of 8,080,000. Float gives 8079.999999999999; the correct answer is 8080.
    expect(calculateCommission('8080000', '0.1').toFixed(2)).toBe('8080.00');
  });

  it('rejects negative inputs instead of producing a negative commission', () => {
    expect(() => calculateCommission('-100', '2')).toThrow(/negative/i);
    expect(() => calculateCommission('100', '-2')).toThrow(/negative/i);
  });

  it('rejects non-numeric inputs', () => {
    expect(() => calculateCommission('abc', '2')).toThrow(/sale price/i);
    expect(() => calculateCommission('100', 'xyz')).toThrow(/commission rate/i);
  });

  it('stays exact at realistic upper bounds', () => {
    // 10 crore at 2.5%
    expect(calculateCommission('100000000', '2.5').toFixed(2)).toBe('2500000.00');
  });
});

describe('sum', () => {
  it('adds, skipping nulls', () => {
    expect(sum(['100.50', '200.25', null, '99.25']).toFixed(2)).toBe('400.00');
  });

  it('returns zero for an empty list, not null', () => {
    expect(sum([]).toFixed(2)).toBe('0.00');
    expect(sum([null, undefined]).toFixed(2)).toBe('0.00');
  });

  it('accumulates many small values without drift', () => {
    // 0.1 added 10 times is 0.9999999999999999 in float arithmetic.
    expect(sum(Array.from({ length: 10 }, () => '0.1')).toFixed(2)).toBe('1.00');
  });
});

describe('percentChange', () => {
  it('computes month-on-month movement', () => {
    expect(percentChange('150', '100')).toBe(50);
    expect(percentChange('50', '100')).toBe(-50);
    expect(percentChange('100', '100')).toBe(0);
  });

  it('returns null when there is no baseline', () => {
    // "+100% vs last month" against zero earnings is true and useless.
    expect(percentChange('100', '0')).toBeNull();
    expect(percentChange('100', null)).toBeNull();
    expect(percentChange(null, '100')).toBeNull();
  });
});

describe('serialize', () => {
  it('always emits two decimal places as a string', () => {
    expect(serialize('5000000')).toBe('5000000.00');
    expect(serialize('0')).toBe('0.00');
    expect(serialize(1234.5)).toBe('1234.50');
  });

  it('never emits scientific notation for large amounts', () => {
    expect(serialize('100000000000')).toBe('100000000000.00');
    expect(serialize('0.01')).toBe('0.01');
  });

  it('passes null through', () => {
    expect(serialize(null)).toBeNull();
  });
});

describe('round', () => {
  it('rounds half away from zero, the way money is expected to round', () => {
    expect(round(toDecimal('1.005')!).toFixed(2)).toBe('1.01');
    expect(round(toDecimal('1.004')!).toFixed(2)).toBe('1.00');
    expect(round(toDecimal('2.675')!).toFixed(2)).toBe('2.68');
  });
});

describe('isWithinRange', () => {
  it('accepts values the NUMERIC(14,2) column can hold', () => {
    expect(isWithinRange(toDecimal('999999999999.99')!)).toBe(true);
    expect(isWithinRange(MAX_MONEY)).toBe(true);
  });

  it('rejects values that would overflow the column', () => {
    expect(isWithinRange(toDecimal('1000000000000')!)).toBe(false);
  });
});

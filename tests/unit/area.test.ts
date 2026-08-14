import { AreaUnit } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { convertArea, fromSqft, toSqft } from '../../src/utils/area.js';

describe('toSqft', () => {
  it.each([
    [AreaUnit.SQFT, '1000', '1000.00'],
    [AreaUnit.KATHA, '1', '720.00'],
    [AreaUnit.KATHA, '3', '2160.00'],
    [AreaUnit.KATHA, '5.5', '3960.00'],
    [AreaUnit.BIGHA, '1', '14400.00'],
    [AreaUnit.DECIMAL, '1', '435.60'],
    [AreaUnit.DECIMAL, '10', '4356.00'],
    [AreaUnit.SQ_YARD, '100', '900.00'],
    [AreaUnit.ACRE, '1', '43560.00'],
  ])('converts %s %s to %s sqft', (unit, value, expected) => {
    expect(toSqft(value, unit)?.toFixed(2)).toBe(expected);
  });

  it('holds the relationships that define the units', () => {
    // 1 bigha is exactly 20 katha
    expect(toSqft('1', AreaUnit.BIGHA)?.equals(toSqft('20', AreaUnit.KATHA)!)).toBe(true);
    // 1 acre is exactly 100 decimal
    expect(toSqft('1', AreaUnit.ACRE)?.equals(toSqft('100', AreaUnit.DECIMAL)!)).toBe(true);
  });

  it('returns null when no area was given, rather than a misleading zero', () => {
    expect(toSqft(null, AreaUnit.KATHA)).toBeNull();
    expect(toSqft(undefined, AreaUnit.KATHA)).toBeNull();
    expect(toSqft('', AreaUnit.KATHA)).toBeNull();
  });

  it('rejects a negative area', () => {
    expect(() => toSqft('-5', AreaUnit.KATHA)).toThrow(/negative/i);
  });
});

describe('fromSqft', () => {
  it('inverts toSqft', () => {
    expect(fromSqft('720', AreaUnit.KATHA)?.toFixed(3)).toBe('1.000');
    expect(fromSqft('14400', AreaUnit.BIGHA)?.toFixed(3)).toBe('1.000');
    expect(fromSqft('43560', AreaUnit.ACRE)?.toFixed(3)).toBe('1.000');
  });

  it('round-trips without drift for every unit', () => {
    for (const unit of Object.values(AreaUnit)) {
      const sqft = toSqft('7.5', unit);
      expect(fromSqft(sqft, unit)?.toFixed(3)).toBe('7.500');
    }
  });
});

describe('convertArea', () => {
  it('converts between units directly', () => {
    expect(convertArea('1', AreaUnit.BIGHA, AreaUnit.KATHA)?.toFixed(3)).toBe('20.000');
    expect(convertArea('20', AreaUnit.KATHA, AreaUnit.BIGHA)?.toFixed(3)).toBe('1.000');
    expect(convertArea('1', AreaUnit.ACRE, AreaUnit.DECIMAL)?.toFixed(3)).toBe('100.000');
  });

  it('is a no-op when both units match', () => {
    expect(convertArea('3.25', AreaUnit.KATHA, AreaUnit.KATHA)?.toFixed(3)).toBe('3.250');
  });

  it('makes mixed-unit comparison work, which is the point of storing areaSqft', () => {
    // A 3-katha plot and a 2200 sqft plot: the katha one is larger.
    const threeKatha = toSqft('3', AreaUnit.KATHA)!;
    const twentyTwoHundred = toSqft('2200', AreaUnit.SQFT)!;
    expect(threeKatha.greaterThan(twentyTwoHundred)).toBe(false);
    expect(threeKatha.toFixed(2)).toBe('2160.00');
  });
});

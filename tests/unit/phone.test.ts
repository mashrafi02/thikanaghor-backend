import { describe, expect, it } from 'vitest';
import {
  formatPhoneForDisplay,
  isValidPhone,
  normalizePhone,
  toPhoneSearchTerm,
  toTelHref,
  toWhatsAppHref,
} from '../../src/utils/phone.js';

describe('normalizePhone', () => {
  it.each([
    ['01712345678'],
    ['+8801712345678'],
    ['8801712345678'],
    ['1712345678'],
    ['01712-345678'],
    ['+880 1712 345678'],
    ['(017) 1234 5678'],
    ['  01712345678  '],
  ])('normalises %s to E.164', (input) => {
    expect(normalizePhone(input)).toBe('+8801712345678');
  });

  it('accepts Bengali digits, which is how the number may well be typed', () => {
    expect(normalizePhone('০১৭১২৩৪৫৬৭৮')).toBe('+8801712345678');
    expect(normalizePhone('+৮৮০১৭১২৩৪৫৬৭৮')).toBe('+8801712345678');
  });

  it('accepts every operator prefix in service', () => {
    // Local form is 01X + 8 subscriber digits, X being the operator digit.
    for (const operator of ['3', '4', '5', '6', '7', '8', '9']) {
      expect(normalizePhone(`01${operator}12345678`)).toBe(`+8801${operator}12345678`);
    }
  });

  it('rejects operator digits that are not assigned', () => {
    expect(normalizePhone('01012345678')).toBeNull();
    expect(normalizePhone('01112345678')).toBeNull();
    expect(normalizePhone('01212345678')).toBeNull();
  });

  it('makes the same person match themselves regardless of how they were entered', () => {
    const forms = ['01712345678', '+8801712345678', '০১৭১২৩৪৫৬৭৮', '01712-345678'];
    const normalized = new Set(forms.map((form) => normalizePhone(form)));
    expect(normalized.size).toBe(1);
  });

  it.each([
    ['012345678901', 'invalid operator prefix 12'],
    ['0171234567', 'one digit short'],
    ['017123456789', 'one digit long'],
    ['+1234567890', 'not a Bangladeshi number'],
    ['abcdefghijk', 'no digits'],
    ['', 'empty'],
    ['00000000000', 'all zeros'],
  ])('rejects %s (%s)', (input) => {
    expect(normalizePhone(input)).toBeNull();
    expect(isValidPhone(input)).toBe(false);
  });
});

describe('formatPhoneForDisplay', () => {
  it('renders the local form people actually read aloud', () => {
    expect(formatPhoneForDisplay('+8801712345678')).toBe('01712-345678');
  });

  it('passes through anything not in the normalised form', () => {
    expect(formatPhoneForDisplay('garbage')).toBe('garbage');
  });
});

describe('link helpers', () => {
  it('builds a tel: href dialers understand', () => {
    expect(toTelHref('+8801712345678')).toBe('tel:+8801712345678');
  });

  it('builds a wa.me href without the leading plus', () => {
    expect(toWhatsAppHref('+8801712345678')).toBe('https://wa.me/8801712345678');
  });
});

describe('toPhoneSearchTerm', () => {
  it('normalises a complete number for an exact match', () => {
    expect(toPhoneSearchTerm('01712345678')).toBe('+8801712345678');
  });

  it('falls back to digits for a partial number, so search works while typing', () => {
    expect(toPhoneSearchTerm('1712')).toBe('1712');
    expect(toPhoneSearchTerm('০১৭১২')).toBe('01712');
  });
});

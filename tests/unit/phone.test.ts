import { describe, expect, it } from 'vitest';
import {
  formatPhoneForDisplay,
  isValidPhone,
  normalizePhone,
  toPhoneSearchTerm,
  toTelHref,
  parsePhone,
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

describe('landlines', () => {
  /**
   * Landlines were rejected outright until the business needed them: offices, developers
   * and land offices are reached on them. The discriminator is the numbering plan, not a
   * guess — every Bangladeshi mobile NSN begins with 1, so anything starting 2-9 is a
   * landline.
   */
  it.each([
    ['02-9123456', '+88029123456', 'Dhaka'],
    ['029123456', '+88029123456', 'Dhaka, no separator'],
    ['031-2345678', '+880312345678', 'Chattogram'],
    ['0821-123456', '+880821123456', 'Sylhet'],
    ['+880 2 55012345', '+880255012345', 'already international'],
  ])('normalises %s to %s (%s)', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
    expect(parsePhone(input)?.kind).toBe('LANDLINE');
  });

  it('classifies mobiles and landlines apart', () => {
    expect(parsePhone('01712345678')?.kind).toBe('MOBILE');
    expect(parsePhone('02-9123456')?.kind).toBe('LANDLINE');
  });

  it('never offers WhatsApp on a landline', () => {
    // A wa.me link for a landline opens a chat that cannot exist. Null is the signal to
    // the UI not to render the button at all.
    expect(toWhatsAppHref('+88029123456')).toBeNull();
    expect(toWhatsAppHref('+8801712345678')).toBe('https://wa.me/8801712345678');
  });

  it('still rejects numbers that are too short or too long to be either', () => {
    expect(normalizePhone('02-912')).toBeNull(); // 6 digits total, below any real number
    expect(normalizePhone('0212345678901')).toBeNull(); // longer than any BD number
  });

  it('gives a landline the trunk zero back and no invented separator', () => {
    // Where the area code ends varies by district, and a dash in the wrong place reads
    // as a different number.
    expect(formatPhoneForDisplay('+88029123456')).toBe('029123456');
    expect(formatPhoneForDisplay('+880312345678')).toBe('0312345678');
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
  it('reduces a complete number to its digits, which the stored form contains', () => {
    // '+8801712345678'.includes('01712345678') — 880 ends in the zero the local form
    // starts with, so no normalisation is needed to match.
    expect(toPhoneSearchTerm('01712345678')).toBe('01712345678');
    expect('+8801712345678'.includes(toPhoneSearchTerm('01712345678'))).toBe(true);
  });

  it('matches a chunk from the middle of a landline', () => {
    // The regression that shipped: `9123456` is a valid *complete* landline NSN on its
    // own, so normalising the search term turned a partial query into a different number
    // and found nothing.
    expect('+88029123456'.includes(toPhoneSearchTerm('9123456'))).toBe(true);
    expect('+88029123456'.includes(toPhoneSearchTerm('029123456'))).toBe(true);
    expect('+88029123456'.includes(toPhoneSearchTerm('+880 2 9123456'))).toBe(true);
  });

  it('falls back to digits for a partial number, so search works while typing', () => {
    expect(toPhoneSearchTerm('1712')).toBe('1712');
    expect(toPhoneSearchTerm('০১৭১২')).toBe('01712');
  });
});

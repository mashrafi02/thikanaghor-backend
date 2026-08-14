import { toAsciiDigits } from './bengali.js';

/**
 * Bangladeshi mobile number normalisation.
 *
 * Numbers get copied out of Facebook posts in every imaginable shape:
 * `01712-345678`, `+880 1712 345678`, `8801712345678`, `০১৭১২৩৪৫৬৭৮`. Storing them
 * as typed makes search useless — the same person would not match themselves. Every
 * number is normalised to E.164 (`+8801712345678`) on write, and search input is
 * normalised the same way before querying.
 *
 * Only mobile numbers are accepted. Landlines exist but no one running this business
 * from a phone is going to be calling them, and accepting them would weaken the
 * validation for no practical gain.
 */

/**
 * National significant number: `1` + one operator digit + 8 subscriber digits = 10.
 *
 * In local form that is `01X XXXXXXXX` (11 digits), where X identifies the operator:
 * 013/016 Airtel-Robi, 014 Banglalink, 015 Teletalk, 017/013 Grameenphone,
 * 018 Robi, 019 Banglalink.
 */
const NSN_PATTERN = /^1[3-9]\d{8}$/;

export const NORMALIZED_PHONE_LENGTH = 14; // "+8801712345678"

/**
 * Reduces any accepted form to `+8801XXXXXXXXX`, or returns null if it is not a
 * valid Bangladeshi mobile number.
 */
export function normalizePhone(input: string): string | null {
  if (!input) return null;

  // Bengali digits first, then strip everything that is not a digit. This discards
  // spaces, dashes, brackets, and a leading "+" — the country code is re-derived below.
  const digits = toAsciiDigits(input).replace(/\D/g, '');
  if (!digits) return null;

  let nsn: string;

  if (digits.startsWith('880')) {
    nsn = digits.slice(3);
  } else if (digits.startsWith('0')) {
    // Local form: 01712345678 → drop the trunk prefix.
    nsn = digits.slice(1);
  } else if (digits.startsWith('1')) {
    // Already bare: 1712345678
    nsn = digits;
  } else {
    return null;
  }

  // NSN_PATTERN already constrains the operator digit to 3-9, so no separate
  // prefix list is needed — one source of truth for what a valid number looks like.
  if (!NSN_PATTERN.test(nsn)) return null;

  return `+880${nsn}`;
}

export function isValidPhone(input: string): boolean {
  return normalizePhone(input) !== null;
}

/**
 * Display form: `01712-345678`. This is how the number is written on a business card
 * in Bangladesh, and how its owner would read it aloud.
 */
export function formatPhoneForDisplay(normalized: string): string {
  if (!normalized.startsWith('+880') || normalized.length !== NORMALIZED_PHONE_LENGTH) {
    return normalized;
  }
  const nsn = normalized.slice(4); // 1712345678
  return `0${nsn.slice(0, 4)}-${nsn.slice(4)}`;
}

/** `tel:` href for click-to-call. E.164 is what dialers expect. */
export function toTelHref(normalized: string): string {
  return `tel:${normalized}`;
}

/** wa.me requires the number with no leading "+". */
export function toWhatsAppHref(normalized: string): string {
  return `https://wa.me/${normalized.replace(/^\+/, '')}`;
}

/**
 * Prepares user input for a phone search. Falls back to digits-only when the input is
 * a partial number, so typing "1712" still matches — a fully normalised search string
 * would find nothing until all eleven digits were typed.
 */
export function toPhoneSearchTerm(input: string): string {
  const normalized = normalizePhone(input);
  if (normalized) return normalized;
  return toAsciiDigits(input).replace(/\D/g, '');
}

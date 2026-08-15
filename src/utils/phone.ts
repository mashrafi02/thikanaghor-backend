import { toAsciiDigits } from './bengali.js';

/**
 * Bangladeshi phone number normalisation — mobile and landline.
 *
 * Numbers get copied out of Facebook posts in every imaginable shape:
 * `01712-345678`, `+880 1712 345678`, `8801712345678`, `০১৭১২৩৪৫৬৭৮`. Storing them
 * as typed makes search useless — the same person would not match themselves. Every
 * number is normalised to E.164 (`+8801712345678`) on write, and search input is
 * normalised the same way before querying.
 *
 * This file previously accepted **mobiles only**, and said so: "no one running this
 * business from a phone is going to be calling them". That turned out to be wrong —
 * offices, developers and land offices are reached on landlines — so landlines are now
 * first-class. The two are still distinguished, because the difference is not cosmetic:
 * a WhatsApp link on a landline is a dead link, and the app must not offer one.
 */

export type PhoneKind = 'MOBILE' | 'LANDLINE';

/**
 * Mobile national significant number: `1` + one operator digit + 8 subscriber digits.
 *
 * In local form that is `01X XXXXXXXX` (11 digits), where X identifies the operator:
 * 013/017 Grameenphone, 014 Banglalink, 015 Teletalk, 016 Airtel, 018 Robi, 019 Banglalink.
 */
const MOBILE_NSN = /^1[3-9]\d{8}$/;

/**
 * Landline national significant number: an area code followed by a subscriber number.
 *
 * Deliberately a shape rule rather than a list of area codes. Bangladesh has several
 * hundred, they are 1–4 digits long, and subscriber numbers run 5–8 digits — an
 * enumerated list would be large, would go stale, and every gap in it would reject a
 * number the user is holding in their hand. Refusing to save a real number is a worse
 * failure here than accepting an implausible one.
 *
 * The leading digit is what separates the two kinds: every mobile NSN starts with 1, so
 * anything starting 2–9 is a landline. That is a property of the numbering plan, not a
 * heuristic.
 *
 *   02-9123456    Dhaka        → NSN 29123456   (8)
 *   031-2345678   Chattogram   → NSN 312345678  (9)
 *   0821-123456   Sylhet       → NSN 821123456  (9)
 */
const LANDLINE_NSN = /^[2-9]\d{6,9}$/;

export interface ParsedPhone {
  /** E.164, e.g. `+8801712345678`. */
  number: string;
  kind: PhoneKind;
}

/** Reduces any accepted input to its national significant number, or null. */
function toNsn(input: string): string | null {
  if (!input) return null;

  // Bengali digits first, then strip everything that is not a digit. This discards
  // spaces, dashes, brackets, and a leading "+" — the country code is re-derived below.
  const digits = toAsciiDigits(input).replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('880')) return digits.slice(3);
  // Local form: 01712345678 / 029123456 → drop the trunk prefix.
  if (digits.startsWith('0')) return digits.slice(1);
  // Already bare: 1712345678
  return digits;
}

/**
 * Parses a Bangladeshi number into its E.164 form and its kind.
 *
 * The kind is derived here, once, rather than re-inferred by every caller that needs to
 * decide whether a WhatsApp link makes sense.
 */
export function parsePhone(input: string): ParsedPhone | null {
  const nsn = toNsn(input);
  if (nsn === null) return null;

  if (MOBILE_NSN.test(nsn)) return { number: `+880${nsn}`, kind: 'MOBILE' };
  if (LANDLINE_NSN.test(nsn)) return { number: `+880${nsn}`, kind: 'LANDLINE' };
  return null;
}

/** E.164 form only, for callers that do not care about the kind (search, filters). */
export function normalizePhone(input: string): string | null {
  return parsePhone(input)?.number ?? null;
}

export function isValidPhone(input: string): boolean {
  return parsePhone(input) !== null;
}

/**
 * Display form.
 *
 * Mobiles become `01712-345678` — how the number is written on a business card in
 * Bangladesh, and how its owner would read it aloud.
 *
 * Landlines get the trunk `0` back and nothing else. Splitting the area code from the
 * subscriber number would require knowing where the boundary is, and it varies by
 * district; a dash in the wrong place is worse than no dash, because it reads as a
 * different number.
 */
export function formatPhoneForDisplay(normalized: string): string {
  if (!normalized.startsWith('+880')) return normalized;
  const nsn = normalized.slice(4);

  if (MOBILE_NSN.test(nsn)) return `0${nsn.slice(0, 4)}-${nsn.slice(4)}`;
  if (LANDLINE_NSN.test(nsn)) return `0${nsn}`;
  return normalized;
}

/** `tel:` href for click-to-call. E.164 is what dialers expect, landline included. */
export function toTelHref(normalized: string): string {
  return `tel:${normalized}`;
}

/**
 * wa.me link, or null when the number cannot be on WhatsApp.
 *
 * Returns null for landlines rather than a link that opens WhatsApp to a chat that can
 * never exist. Callers render the button only when this is non-null.
 */
export function toWhatsAppHref(normalized: string): string | null {
  const nsn = normalized.startsWith('+880') ? normalized.slice(4) : '';
  if (!MOBILE_NSN.test(nsn)) return null;
  return `https://wa.me/${normalized.replace(/^\+/, '')}`;
}

/**
 * Prepares user input for a phone search: the digits, and nothing else.
 *
 * This used to normalise a complete-looking number to E.164 first and fall back to digits
 * only for partials. That broke the moment landlines were accepted. A landline NSN can be
 * as short as seven digits, so a *partial* query like `9123456` now looks like a complete
 * landline, normalises to `+8809123456`, and fails to match the `+88029123456` it was
 * typed from — searching for a middle chunk of a number silently found nothing.
 *
 * Digits alone are strictly better here, because every stored number is `+880` + NSN and
 * `880` ends in a zero: the local form `01712345678` is already a substring of
 * `+8801712345678`, as are the bare NSN, the `880…` form and the `+880…` form. One
 * substring match covers every shape a number gets typed in, with no normalisation to get
 * wrong.
 */
export function toPhoneSearchTerm(input: string): string {
  return toAsciiDigits(input).replace(/\D/g, '');
}

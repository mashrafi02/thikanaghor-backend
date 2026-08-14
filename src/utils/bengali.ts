/**
 * Bengali numeral handling.
 *
 * Deliberately NOT applied as a blanket sanitiser over every incoming string. A
 * property title like "৫ কাঠা জমি" is Bangla prose, and rewriting it to "5 কাঠা জমি"
 * would corrupt data the user typed on purpose. Digit conversion belongs only on
 * fields that are genuinely numeric, which is why this is a Zod preprocessor rather
 * than a middleware.
 */

/** U+09E6 BENGALI DIGIT ZERO … U+09EF BENGALI DIGIT NINE */
const BENGALI_ZERO = 0x09e6;
const BENGALI_DIGITS = /[০-৯]/g;

/** "১২৩" → "123". Leaves every other character alone. */
export function toAsciiDigits(input: string): string {
  return input.replace(BENGALI_DIGITS, (digit) =>
    String(digit.codePointAt(0)! - BENGALI_ZERO),
  );
}

/** True if the string contains at least one Bengali digit. */
export function hasBengaliDigits(input: string): boolean {
  BENGALI_DIGITS.lastIndex = 0;
  return BENGALI_DIGITS.test(input);
}

/**
 * Normalises a numeric field that may arrive in either script, as either a string or
 * a number. Returns the input untouched when it is not string-like, so Zod produces
 * its own type error rather than this silently swallowing the value.
 *
 *   z.preprocess(numericInput, z.coerce.number())
 */
export function numericInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;

  const normalized = toAsciiDigits(value)
    .trim()
    // Thousands separators, in both the ASCII and Bengali comma forms.
    .replace(/[,,৷]/g, '');

  return normalized;
}

import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../config/constants.js';
import { numericInput } from '../utils/bengali.js';
import { isWithinRange, serialize, toDecimal } from '../utils/money.js';
import { isValidPhone, parsePhone } from '../utils/phone.js';

/**
 * Reusable schema primitives.
 *
 * Two things are centralised here on purpose. Money parsing, so that every amount in
 * the API is validated and normalised identically — a rule enforced in one place
 * cannot drift between endpoints. And Bengali numeral handling, applied only to
 * fields that are genuinely numeric: converting digits globally would corrupt Bangla
 * prose the user typed deliberately (see utils/bengali.ts).
 */

export const uuidParam = (field = 'id') =>
  z.object({ [field]: z.string().uuid('Invalid id') });

/**
 * A Taka amount. Accepts a number or a string, in ASCII or Bengali digits, with or
 * without thousands separators. Always outputs a normalised 2dp string, which is what
 * both Prisma and the API response expect.
 */
export function moneyField(label: string) {
  return z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value.toString() : numericInput(value)))
    .superRefine((value, ctx) => {
      const decimal = toDecimal(value as string);

      if (decimal === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} must be a number` });
        return;
      }
      if (decimal.isNegative()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} cannot be negative` });
        return;
      }
      if (!isWithinRange(decimal)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is too large` });
      }
    })
    .transform((value) => serialize(value as string) as string);
}

/** A commission percentage: 0–100, at most 2 decimal places. */
export const commissionRateField = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === 'number' ? value.toString() : numericInput(value)))
  .superRefine((value, ctx) => {
    const decimal = toDecimal(value as string);

    if (decimal === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Commission rate must be a number',
      });
      return;
    }
    if (decimal.isNegative() || decimal.greaterThan(100)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Commission rate must be between 0 and 100',
      });
    }
  })
  .transform((value) => toDecimal(value as string)!.toFixed(2));

/** A non-money numeric field, e.g. land area or a bedroom count. */
export function numberField(
  label: string,
  options: { min?: number; max?: number; integer?: boolean } = {},
) {
  return z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value : Number(numericInput(value))))
    .superRefine((value, ctx) => {
      if (!Number.isFinite(value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} must be a number` });
        return;
      }
      if (options.integer && !Number.isInteger(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be a whole number`,
        });
      }
      if (options.min !== undefined && value < options.min) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be at least ${String(options.min)}`,
        });
      }
      if (options.max !== undefined && value > options.max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be at most ${String(options.max)}`,
        });
      }
    });
}

/**
 * The contact numbers on a property or a buyer.
 *
 * `kind` is **not** accepted from the client. It is derived from the number itself by
 * `parsePhone`, because it decides whether a WhatsApp link is offered and a client that
 * mislabelled a landline as a mobile would produce a button that goes nowhere.
 *
 * At least one number is required — it is one of the four fields the whole record exists
 * to capture. The cap is a sanity bound, not a business rule.
 */
export const phoneList = (label: string, { min = 1, max = 8 } = {}) =>
  z
    .array(
      z.object({
        number: z
          .string()
          .trim()
          .min(1, `${label} is required`)
          .refine(isValidPhone, `${label} must be a valid Bangladeshi phone number`),
        label: z.string().trim().max(60).optional(),
      }),
    )
    .min(min, min === 1 ? `${label} is required` : `At least ${min} ${label} required`)
    .max(max, `At most ${max} numbers`)
    .transform((entries) =>
      entries.map((entry, index) => {
        // Non-null: `isValidPhone` above already rejected anything unparseable.
        const parsed = parsePhone(entry.number)!;
        return {
          number: parsed.number,
          kind: parsed.kind,
          label: entry.label ?? null,
          sortOrder: index,
        };
      }),
    )
    .superRefine((entries, context) => {
      // Duplicates are a data-entry slip, not a meaningful state: the same number twice
      // renders two identical call buttons. Checked after normalisation so `01712-345678`
      // and `+8801712345678` are recognised as the same number.
      const seen = new Set<string>();
      for (const [index, entry] of entries.entries()) {
        if (seen.has(entry.number)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, 'number'],
            message: 'This number is already listed',
          });
        }
        seen.add(entry.number);
      }
    });

/** Trimmed text with a length cap, so nothing unbounded reaches the database. */
export const shortText = (label: string, max = 255) =>
  z.string().trim().min(1, `${label} is required`).max(max, `${label} is too long`);

export const optionalText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max, 'This text is too long')
    .transform((value) => (value === '' ? undefined : value))
    .optional();

/**
 * Query strings arrive as strings, and a repeated parameter (`?status=NEW&status=SOLD`)
 * arrives as an array. This accepts both plus a comma-separated form, so the frontend
 * can build URLs whichever way is convenient.
 */
export function enumArrayQuery<T extends readonly [string, ...string[]]>(values: T) {
  return z
    .union([z.string(), z.array(z.string())])
    .transform((value) =>
      (Array.isArray(value) ? value : value.split(',')).map((v) => v.trim()).filter(Boolean),
    )
    .pipe(z.array(z.enum(values)))
    .optional();
}

/** The same repeated-or-comma-separated handling, for free-text lists such as tags. */
export const stringArrayQuery = z
  .union([z.string(), z.array(z.string())])
  .transform((value) =>
    (Array.isArray(value) ? value : value.split(','))
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 20),
  )
  .optional();

/** Pagination. An oversized `limit` is rejected rather than silently clamped — a
 *  caller asking for 500 rows should learn it cannot have them, not quietly get 100. */
export const paginationQuery = {
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_PAGE_SIZE, `Limit cannot exceed ${String(MAX_PAGE_SIZE)}`)
    .default(DEFAULT_PAGE_SIZE),
};

/** An ISO date from a query string, normalised to a Date. */
export const dateQuery = z.coerce.date().optional();

export const searchQuery = z
  .string()
  .trim()
  .max(200, 'Search term is too long')
  .transform((value) => (value === '' ? undefined : value))
  .optional();

import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

loadDotenv();

/**
 * Environment configuration.
 *
 * Parsed exactly once, at import time. Every other module imports the typed `env`
 * object from here and never touches `process.env` directly — that way a missing or
 * malformed variable fails loudly at startup with a readable report, instead of
 * surfacing as `undefined` somewhere deep in a request handler at 2am.
 */

/** Values that must never survive into a running server. */
const PLACEHOLDER_PATTERNS = [/^CHANGE_ME/i, /^your[-_]/i, /^xxx+$/i, /^placeholder$/i];

const booleanFromString = z.enum(['true', 'false']).transform((value) => value === 'true');

const secret = z
  .string()
  .min(32, 'must be at least 32 characters — generate one with `openssl rand -base64 48`')
  .refine(
    (value) => !PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value)),
    'is still set to its placeholder value from .env.example',
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z
      .string()
      .url()
      .refine(
        (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
        'must be a PostgreSQL connection string',
      ),

    APP_SECRET: secret,

    // Comma-separated list of exact origins. Trailing slashes are stripped so a
    // stray "/" in .env cannot silently break CORS.
    CORS_ORIGIN: z
      .string()
      .min(1)
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      )
      .refine((origins) => origins.length > 0, 'must contain at least one origin'),

    COOKIE_SECURE: booleanFromString.default('false'),
    COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('lax'),
    // Empty string means "host-only cookie", which is what lets us use __Host-.
    COOKIE_DOMAIN: z
      .string()
      .transform((value) => value.trim())
      .transform((value) => (value.length > 0 ? value : undefined))
      .optional(),

    SESSION_TTL_DAYS: z.coerce.number().int().positive().max(365).default(7),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().positive().max(365).default(30),

    LOGIN_MAX_ATTEMPTS: z.coerce.number().int().positive().max(50).default(5),
    LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().positive().max(1440).default(15),

    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  })
  // Browsers silently drop `SameSite=None` cookies that are not also `Secure`,
  // which presents as "login works but the session never sticks". Catch it here.
  .refine((env) => !(env.COOKIE_SAMESITE === 'none' && !env.COOKIE_SECURE), {
    message:
      'COOKIE_SAMESITE=none requires COOKIE_SECURE=true — browsers reject the cookie otherwise',
    path: ['COOKIE_SAMESITE'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && !env.COOKIE_SECURE), {
    message: 'COOKIE_SECURE must be true in production',
    path: ['COOKIE_SECURE'],
  })
  .refine((env) => env.SESSION_ABSOLUTE_TTL_DAYS >= env.SESSION_TTL_DAYS, {
    message: 'SESSION_ABSOLUTE_TTL_DAYS must be >= SESSION_TTL_DAYS',
    path: ['SESSION_ABSOLUTE_TTL_DAYS'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.TRUST_PROXY === 0), {
    message:
      'TRUST_PROXY must not be 0 in production — every request would appear to come from the proxy, so one blocked IP locks out everyone. Count the hops in front of this server: 1 for Render alone, 2 when Vercel rewrites /api to it as well. Verify rather than guess — see .env.production.',
    path: ['TRUST_PROXY'],
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  • ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');

  process.stderr.write(
    `\nInvalid environment configuration:\n\n${issues}\n\n` +
      `Compare your .env against .env.example and try again.\n\n`,
  );
  process.exit(1);
}

const raw = parsed.data;

/**
 * The `__Host-` prefix tells the browser to reject the cookie unless it is Secure,
 * host-only (no Domain) and Path=/. It is free defence against a subdomain being
 * able to overwrite the session cookie — but it is only legal when those conditions
 * actually hold, so fall back to a plain name in local http development.
 */
const useHostPrefix = raw.COOKIE_SECURE && raw.COOKIE_DOMAIN === undefined;

export const env = {
  ...raw,

  isDev: raw.NODE_ENV === 'development',
  isProd: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',

  sessionCookieName: useHostPrefix ? '__Host-tg_session' : 'tg_session',
  csrfCookieName: useHostPrefix ? '__Host-tg_csrf' : 'tg_csrf',
} as const;

export type Env = typeof env;

/**
 * The error vocabulary.
 *
 * Every failure the API can report has a stable machine code here, alongside its HTTP
 * status and an English message. The code is what the frontend translates; the message
 * is the fallback for logs, curl, and any client without a translation.
 *
 * Why codes rather than shipping the English message straight to the UI: Bangla is this
 * app's default language, and a screen that is entirely Bangla until something goes
 * wrong — then switches to English — is exactly the moment a user most needs to
 * understand what happened.
 *
 * **This list is mirrored in the frontend** (`src/lib/errorMessages.ts`). A test there
 * asserts every code has a translation in both languages, so adding one here without
 * adding the strings fails the frontend build rather than silently rendering a code.
 *
 * `params` exist so a translated string can be interpolated rather than concatenated —
 * word order differs between the two languages, and "Try again in {{minutes}} minutes"
 * cannot be built by gluing an English suffix onto a number.
 */

type Definition<P> = {
  status: number;
  message: (params: P) => string;
};

function def<P = void>(status: number, message: (params: P) => string): Definition<P> {
  return { status, message };
}

export const ERROR_DEFINITIONS = {
  // ── auth ───────────────────────────────────────────────────────────────────
  AUTH_INVALID_CREDENTIALS: def(401, () => 'Email or password is incorrect'),
  AUTH_REQUIRED: def(401, () => 'You are not logged in'),
  AUTH_SESSION_EXPIRED: def(401, () => 'Your session has expired. Please log in again'),
  AUTH_ACCOUNT_LOCKED: def<{ minutes: number }>(
    429,
    (p) =>
      `Too many failed attempts. Try again in ${String(p.minutes)} minute${p.minutes === 1 ? '' : 's'}`,
  ),
  AUTH_CURRENT_PASSWORD_INCORRECT: def(400, () => 'Current password is incorrect'),
  AUTH_PASSWORD_UNCHANGED: def(
    400,
    () => 'New password must be different from the current one',
  ),
  SESSION_NOT_FOUND: def(404, () => 'Session not found'),

  // ── request integrity ──────────────────────────────────────────────────────
  CSRF_TOKEN_MISSING: def(403, () => 'Missing security token. Refresh the page and try again'),
  CSRF_TOKEN_INVALID: def(403, () => 'Invalid security token. Refresh the page and try again'),
  RATE_LIMITED: def<{ minutes: number }>(
    429,
    (p) => `Too many requests. Try again in ${String(p.minutes)} minutes`,
  ),
  ORIGIN_NOT_ALLOWED: def<{ origin: string }>(403, (p) => `Origin ${p.origin} is not allowed`),
  ROUTE_NOT_FOUND: def<{ method: string; path: string }>(
    404,
    (p) => `Cannot ${p.method} ${p.path}`,
  ),
  BODY_INVALID_JSON: def(400, () => 'Request body is not valid JSON'),
  BODY_TOO_LARGE: def(413, () => 'Request body is too large'),
  BODY_UNSUPPORTED_ENCODING: def(415, () => 'Unsupported content encoding'),
  BODY_TOO_DEEP: def(400, () => 'Request data is nested too deeply'),
  BODY_TOO_MANY_FIELDS: def(400, () => 'Request data has too many fields'),

  // ── validation ─────────────────────────────────────────────────────────────
  /** Field-level detail travels in `details`, keyed by field name. */
  VALIDATION_FAILED: def<{ summary: string }>(400, (p) => `Invalid input data. ${p.summary}`),
  INVALID_INPUT: def(400, () => 'Invalid request data'),

  // ── persistence ────────────────────────────────────────────────────────────
  DUPLICATE_RECORD: def<{ field?: string }>(409, (p) =>
    p.field
      ? `A record with this ${p.field} already exists`
      : 'A record with these details already exists',
  ),
  RECORD_NOT_FOUND: def(404, () => 'The requested record does not exist'),
  REFERENCE_NOT_FOUND: def(400, () => 'A referenced record does not exist'),
  VALUE_TOO_LONG: def<{ field?: string }>(400, (p) =>
    p.field ? `The value for ${p.field} is too long` : 'A submitted value is too long',
  ),
  FIELD_REQUIRED: def<{ field?: string }>(400, (p) =>
    p.field ? `${p.field} is required` : 'A required field was missing',
  ),
  RECORD_IN_USE: def(
    409,
    () => 'This record is still referenced by other records and cannot be changed',
  ),

  // ── property ───────────────────────────────────────────────────────────────
  PROPERTY_NOT_FOUND: def(404, () => 'Property not found'),
  PROPERTY_STATUS_UNCHANGED: def<{ status: string }>(
    400,
    (p) => `This property is already marked as ${p.status}`,
  ),
  PROPERTY_STATUS_TRANSITION_INVALID: def<{ from: string; to: string; allowed: string[] }>(
    409,
    (p) => `Cannot move from ${p.from} to ${p.to}. Allowed: ${p.allowed.join(', ')}`,
  ),
  PROPERTY_STATUS_TERMINAL: def<{ from: string }>(
    409,
    (p) => `A property that is ${p.from} cannot change status`,
  ),
  PROPERTY_ALREADY_CLOSED: def(409, () => 'This deal is already closed'),
  PROPERTY_REOPEN_REQUIRED: def(
    409,
    () => 'This deal was marked as lost. Reopen it before closing as sold',
  ),
  PROPERTY_COMMISSION_REQUIRES_CLOSE: def(
    400,
    () => 'Commission can only be recorded on a closed deal',
  ),
  PROPERTY_NOT_DELETED: def(400, () => 'This property is not deleted'),

  // ── buyer & inquiry ────────────────────────────────────────────────────────
  BUYER_NOT_FOUND: def(404, () => 'Buyer not found'),
  BUYER_NOT_DELETED: def(400, () => 'This buyer is not deleted'),
  INQUIRY_NOT_FOUND: def(404, () => 'Inquiry not found'),
  INQUIRY_DUPLICATE: def<{ buyerName: string }>(
    409,
    (p) => `${p.buyerName} has already been linked to this property`,
  ),

  // ── video links ────────────────────────────────────────────────────────────
  VIDEO_URL_EMPTY: def(400, () => 'Video link cannot be empty'),
  VIDEO_URL_MALFORMED: def(
    400,
    () => 'That is not a valid link. Paste the full address including https://',
  ),
  VIDEO_SCHEME_UNSUPPORTED: def(400, () => 'Only https links are supported'),
  VIDEO_HOST_UNSUPPORTED: def(
    400,
    () =>
      'Only Facebook, TikTok and YouTube links can be embedded. Paste a link from one of those',
  ),
  VIDEO_ID_NOT_FOUND: def<{ provider: string }>(
    400,
    (p) => `Could not find a video id in that ${p.provider} link`,
  ),
  VIDEO_TIKTOK_SHORT_LINK: def(
    400,
    () =>
      'Short TikTok links cannot be embedded. Open the video and copy the full link, which looks like tiktok.com/@username/video/1234567890',
  ),

  // ── catch-all ──────────────────────────────────────────────────────────────
  INTERNAL: def(500, () => 'Something went wrong. Please try again later'),
} as const;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

/** The params a given code's message needs, or `void` when it needs none. */
export type ParamsFor<C extends ErrorCode> = Parameters<
  (typeof ERROR_DEFINITIONS)[C]['message']
>[0];

export const ERROR_CODES = Object.keys(ERROR_DEFINITIONS) as ErrorCode[];

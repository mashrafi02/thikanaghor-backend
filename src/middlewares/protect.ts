import type { Request, RequestHandler } from 'express';
import { env } from '../config/env.js';
import { validateSession } from '../services/session.service.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';
import { appError } from '../utils/globalError.js';

/**
 * Authentication gate.
 *
 * Reads the session cookie, validates it, and attaches `req.user` and `req.session`.
 * Anything invalid — missing, unknown, expired, revoked, or issued before the last
 * password change — produces the same 401 with the same message. Distinguishing them
 * would tell an attacker whether a token was ever real.
 */

/** Pulls the session token out of the request. Cookie only — no Authorization header
 *  fallback, because a header-based token would not benefit from httpOnly and would
 *  reintroduce the XSS exfiltration risk the cookie design avoids. */
export function extractSessionToken(req: Request): string | null {
  const cookies = req.cookies as Record<string, string> | undefined;
  return cookies?.[env.sessionCookieName] ?? null;
}

export const protect: RequestHandler = asyncErrorHandler(async (req, _res, next) => {
  const token = extractSessionToken(req);

  if (!token) {
    next(appError('AUTH_REQUIRED'));
    return;
  }

  const validated = await validateSession(token);

  if (!validated) {
    next(appError('AUTH_SESSION_EXPIRED'));
    return;
  }

  req.user = validated.user;
  req.session = {
    id: validated.session.id,
    expiresAt: validated.session.expiresAt,
  };

  next();
});

/**
 * Narrowing helper for controllers behind `protect`.
 *
 * `req.user` is optional on the Express type because public routes exist. Rather than
 * sprinkle non-null assertions through every controller — which would silently become
 * wrong if a route were ever mounted without `protect` — this throws loudly instead.
 */
export function requireUser(req: Request): {
  user: NonNullable<Request['user']>;
  sessionId: string;
} {
  if (!req.user || !req.session) {
    throw appError('AUTH_REQUIRED');
  }
  return { user: req.user, sessionId: req.session.id };
}

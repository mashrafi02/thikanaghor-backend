import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { csrfCookieOptions, sessionTtlMs } from '../config/cookie.js';
import { env } from '../config/env.js';
import { appError } from '../utils/globalError.js';

/**
 * CSRF protection: signed double-submit cookie.
 *
 * The server sets a token in a readable cookie; the frontend echoes it in an
 * `X-CSRF-Token` header on every state-changing request. An attacker's page on
 * another origin can cause the browser to *send* the session cookie, but it can
 * neither read our cookie nor set a custom header — so it cannot produce a matching
 * pair.
 *
 * The token is HMAC-signed rather than raw random. Plain double-submit trusts that
 * nothing else can write a cookie to this domain, which is not quite true: a
 * compromised sibling subdomain can set a cookie on the parent domain and thereby
 * choose both halves of the pair. Requiring a valid signature means only this server
 * can mint an acceptable token.
 *
 * This is defence in depth alongside `SameSite`. When the app runs behind the Vercel
 * rewrite (SameSite=Lax) that alone stops most of this; in the direct cross-site
 * deployment (SameSite=None) this middleware is the actual protection.
 */

const TOKEN_BYTES = 32;
const SEPARATOR = '.';

/** Methods that must not change state, and so need no token. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function sign(value: string): string {
  return createHmac('sha256', env.APP_SECRET).update(value).digest('base64url');
}

/** Length-safe comparison. timingSafeEqual throws on length mismatch, so that is
 *  checked first — and a length difference is not secret anyway. */
function safeEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

function isValidToken(token: string): boolean {
  const separatorIndex = token.lastIndexOf(SEPARATOR);
  if (separatorIndex <= 0) return false;

  const nonce = token.slice(0, separatorIndex);
  const signature = token.slice(separatorIndex + 1);

  return safeEqual(signature, sign(nonce));
}

/** Mints a token and sets the cookie. Returns it so it can also go in the response
 *  body — a frontend that cannot read the cookie for any reason still gets it. */
export function issueCsrfToken(res: Response): string {
  const nonce = randomBytes(TOKEN_BYTES).toString('base64url');
  const token = `${nonce}${SEPARATOR}${sign(nonce)}`;

  res.cookie(env.csrfCookieName, token, csrfCookieOptions(sessionTtlMs));
  return token;
}

function readCsrfCookie(req: Request): string | null {
  const cookies = req.cookies as Record<string, string> | undefined;
  return cookies?.[env.csrfCookieName] ?? null;
}

/**
 * Enforces the token on state-changing requests.
 *
 * Runs before `protect` on mutating routes so an unauthenticated forged request is
 * rejected without touching the database.
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const cookieToken = readCsrfCookie(req);
  const headerToken = req.get('x-csrf-token');

  if (!cookieToken || !headerToken) {
    next(appError('CSRF_TOKEN_MISSING'));
    return;
  }

  // Both halves must match each other AND carry our signature. The signature check
  // is what a cookie-injecting attacker cannot satisfy.
  if (!safeEqual(cookieToken, headerToken) || !isValidToken(cookieToken)) {
    next(appError('CSRF_TOKEN_INVALID'));
    return;
  }

  next();
};

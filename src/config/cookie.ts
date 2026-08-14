import type { CookieOptions } from 'express';
import { env } from './env.js';

/**
 * Cookie configuration.
 *
 * Every flag is driven by env so the same build works in three deployment shapes
 * without a code change:
 *
 *   local dev        http://localhost      → secure=false, sameSite=lax
 *   Vercel rewrite   one apparent origin   → secure=true,  sameSite=lax   (preferred)
 *   direct cross-site vercel.app→onrender  → secure=true,  sameSite=none
 *
 * `path: '/'` and the absent Domain (unless COOKIE_DOMAIN is set) are what make the
 * `__Host-` prefix legal; env.ts picks the prefixed cookie name when both hold.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

function baseOptions(): CookieOptions {
  return {
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: '/',
    ...(env.COOKIE_DOMAIN !== undefined && { domain: env.COOKIE_DOMAIN }),
  };
}

/**
 * The session cookie. `httpOnly` is the important one: JavaScript must never be able
 * to read the session token, so an XSS bug in the frontend cannot exfiltrate it.
 */
export function sessionCookieOptions(maxAgeMs: number): CookieOptions {
  return { ...baseOptions(), httpOnly: true, maxAge: maxAgeMs };
}

/**
 * The CSRF cookie. Deliberately NOT httpOnly — the double-submit pattern requires the
 * frontend to read this value and echo it back in a header. That is safe: the token
 * is worthless without also being able to make the request, and an attacker on another
 * origin can neither read the cookie nor set the header.
 */
export function csrfCookieOptions(maxAgeMs: number): CookieOptions {
  return { ...baseOptions(), httpOnly: false, maxAge: maxAgeMs };
}

/**
 * Options for clearing a cookie.
 *
 * `maxAge` is omitted on purpose: a clear must match the original cookie's name,
 * path, domain, secure and sameSite attributes exactly, or the browser treats it as a
 * different cookie and the original survives. This is the classic "logout does not
 * log out" bug.
 */
export function clearCookieOptions(): CookieOptions {
  return baseOptions();
}

export const sessionTtlMs = env.SESSION_TTL_DAYS * DAY_MS;
export const sessionAbsoluteTtlMs = env.SESSION_ABSOLUTE_TTL_DAYS * DAY_MS;

import cors, { type CorsOptions } from 'cors';
import helmet from 'helmet';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { appError } from '../utils/globalError.js';

/**
 * Security headers and CORS.
 *
 * Worth being precise about scope: this service returns JSON and never renders HTML,
 * so its own CSP only needs to lock itself down — `default-src 'none'` is both the
 * strictest and the most accurate policy for a pure API.
 *
 * The `frame-src` allow-list for Facebook/TikTok/YouTube embeds does NOT belong here.
 * A CSP header governs the document that received it, and the document showing those
 * iframes is the React app served by Vercel. That policy is set in the frontend's
 * `vercel.json`. `config/constants.ts` holds the shared host list so the two cannot
 * drift apart.
 */
export const securityHeaders: RequestHandler = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
    },
  },
  // Browsers must not sniff a JSON response into something executable.
  xContentTypeOptions: true,
  // Nothing here should ever be framed.
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  // 180 days, subdomains included. Only meaningful over HTTPS, so production only —
  // sending it in dev would pin localhost to https in the browser's HSTS cache and
  // make plain http development impossible until it expires.
  ...(env.isProd && {
    hsts: { maxAge: 15_552_000, includeSubDomains: true, preload: false },
  }),
  // Hides the "X-Powered-By: Express" fingerprint.
  hidePoweredBy: true,
  crossOriginResourcePolicy: { policy: 'same-site' },
});

const corsOptions: CorsOptions = {
  origin(requestOrigin, callback) {
    // Same-origin requests, curl and server-to-server calls send no Origin header.
    // They are not subject to the browser's cross-origin rules, so allowing them
    // here does not weaken anything — CSRF protection is what guards those.
    if (!requestOrigin) {
      callback(null, true);
      return;
    }

    const normalized = requestOrigin.replace(/\/+$/, '');
    if (env.CORS_ORIGIN.includes(normalized)) {
      callback(null, true);
      return;
    }

    callback(appError('ORIGIN_NOT_ALLOWED', { origin: requestOrigin }));
  },
  // Required for the session cookie to be sent at all on cross-origin requests.
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id'],
  exposedHeaders: ['X-Request-Id'],
  // Cache the preflight for 24h so mutations are not preceded by an OPTIONS
  // round-trip every time.
  maxAge: 86_400,
};

export const corsMiddleware = cors(corsOptions);

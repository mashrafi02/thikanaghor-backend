/**
 * Values that are part of the application's contract rather than its deployment.
 * Anything an operator might reasonably want to change per-environment belongs in
 * `env.ts` instead.
 */

/** Request body cap. Records are text-only, so this is generous already. */
export const JSON_BODY_LIMIT = '100kb';

/** General API rate limit, applied to every route. */
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MAX_REQUESTS = 300;

/** Session `lastUsedAt` is only written if it is at least this stale, so a burst of
 *  requests does not turn into a burst of UPDATEs on the sessions table. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** Bytes of entropy in a session token before hex encoding. */
export const SESSION_TOKEN_BYTES = 32;

/** Pagination. `limit` above MAX is rejected by the validator rather than clamped,
 *  so a caller never silently gets fewer rows than it asked for. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** A deal with no status change in this long shows up on the dashboard's attention list. */
export const STALE_DEAL_DAYS = 14;

/** Video hosts allowed in an iframe. Kept here because `utils/video.ts` and the CSP
 *  in `middlewares/security.ts` must agree — divergence means either a blocked embed
 *  or a hole in the frame-src policy. */
export const VIDEO_EMBED_HOSTS = [
  'https://www.facebook.com',
  'https://www.tiktok.com',
  'https://www.youtube-nocookie.com',
] as const;

/**
 * Hosts serving video poster images, for the frontend CSP's `img-src`.
 *
 * Separate from VIDEO_EMBED_HOSTS because they are genuinely different directives and
 * different hosts: a video is framed from `youtube-nocookie.com` but its thumbnail comes
 * from `ytimg.com`. Listing them together would either over-permit `frame-src` or leave
 * `img-src` short, and a missing entry here shows up as a silently blank poster.
 *
 * TikTok signs its CDN URLs on a rotating subdomain (`p16-…`, `p19-…`), so the wildcard
 * is deliberate — pinning one would break the day they change it.
 *
 * Facebook is absent on purpose: it publishes no thumbnail without a registered app
 * token, so nothing is ever loaded from it.
 */
export const VIDEO_THUMBNAIL_HOSTS = [
  'https://i.ytimg.com',
  'https://*.tiktokcdn.com',
  'https://*.tiktokcdn-us.com',
] as const;

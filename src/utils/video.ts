import { VideoProvider } from '@prisma/client';
import { appError } from './globalError.js';

/**
 * Video URL parsing and embed construction.
 *
 * This is the most security-sensitive utility in the codebase: its output goes
 * directly into an iframe `src` in the browser. The design is therefore
 * allow-list-only, in both directions —
 *
 *  • **Input**: the URL must parse, use http/https, and its hostname must appear in
 *    HOST_PROVIDERS below. A `javascript:` or `data:` URL never gets past the
 *    protocol check, and an unknown host is rejected outright rather than
 *    passed through.
 *  • **Output**: embed URLs are *built*, never derived by string-editing the input.
 *    For YouTube and TikTok only an extracted id (matched against a strict character
 *    class) is interpolated; for Facebook the original URL is URL-encoded into a
 *    query parameter. A client-supplied `embedUrl` is never accepted or stored.
 */

export interface ParsedVideo {
  provider: VideoProvider;
  /** The URL as given, minus tracking parameters — shown as the "open original" link. */
  url: string;
  /** Safe to use as an iframe src. */
  embedUrl: string;
  /** Provider-native id where one exists. Absent for Facebook post URLs. */
  externalId?: string;
}

/** Exact hostnames only. No suffix matching — "youtube.com.evil.test" must not pass. */
const HOST_PROVIDERS = new Map<string, VideoProvider>([
  ['youtube.com', VideoProvider.YOUTUBE],
  ['www.youtube.com', VideoProvider.YOUTUBE],
  ['m.youtube.com', VideoProvider.YOUTUBE],
  ['music.youtube.com', VideoProvider.YOUTUBE],
  ['youtu.be', VideoProvider.YOUTUBE],

  ['facebook.com', VideoProvider.FACEBOOK],
  ['www.facebook.com', VideoProvider.FACEBOOK],
  ['m.facebook.com', VideoProvider.FACEBOOK],
  ['web.facebook.com', VideoProvider.FACEBOOK],
  ['fb.watch', VideoProvider.FACEBOOK],

  ['tiktok.com', VideoProvider.TIKTOK],
  ['www.tiktok.com', VideoProvider.TIKTOK],
  ['m.tiktok.com', VideoProvider.TIKTOK],
  ['vm.tiktok.com', VideoProvider.TIKTOK],
  ['vt.tiktok.com', VideoProvider.TIKTOK],
]);

/** YouTube ids are exactly 11 characters from this set. */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
/** TikTok video ids are long digit strings (19 at present; the range is deliberately loose). */
const TIKTOK_ID = /^\d{8,24}$/;

/** Analytics parameters that make two links to the same video look different. */
const TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'igshid',
  '_rdr',
  'mibextid',
  'is_from_webapp',
  'sender_device',
];

function stripTracking(url: URL): URL {
  const cleaned = new URL(url.toString());
  for (const param of TRACKING_PARAMS) {
    cleaned.searchParams.delete(param);
  }
  return cleaned;
}

// ── provider-specific extraction ─────────────────────────────────────────────

function parseYouTube(url: URL): ParsedVideo {
  const segments = url.pathname.split('/').filter(Boolean);
  let id: string | undefined;

  if (url.hostname === 'youtu.be') {
    id = segments[0];
  } else if (segments[0] === 'watch') {
    id = url.searchParams.get('v') ?? undefined;
  } else if (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live') {
    id = segments[1];
  }

  if (!id || !YOUTUBE_ID.test(id)) {
    throw appError('VIDEO_ID_NOT_FOUND', { provider: 'YouTube' });
  }

  return {
    provider: VideoProvider.YOUTUBE,
    url: stripTracking(url).toString(),
    // youtube-nocookie serves the same video without setting tracking cookies.
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    externalId: id,
  };
}

function parseTikTok(url: URL): ParsedVideo {
  // vm./vt. links are opaque redirects — the video id is only discoverable by
  // following them over the network. Rather than make an outbound request from a
  // request handler (slow, and a small SSRF surface), ask for the full link.
  if (url.hostname === 'vm.tiktok.com' || url.hostname === 'vt.tiktok.com') {
    throw appError('VIDEO_TIKTOK_SHORT_LINK');
  }

  const segments = url.pathname.split('/').filter(Boolean);
  const videoIndex = segments.indexOf('video');
  const id = videoIndex >= 0 ? segments[videoIndex + 1] : undefined;

  if (!id || !TIKTOK_ID.test(id)) {
    throw appError('VIDEO_ID_NOT_FOUND', { provider: 'TikTok' });
  }

  return {
    provider: VideoProvider.TIKTOK,
    url: stripTracking(url).toString(),
    embedUrl: `https://www.tiktok.com/embed/v2/${id}`,
    externalId: id,
  };
}

function parseFacebook(url: URL): ParsedVideo {
  const cleaned = stripTracking(url);

  // Facebook's plugin takes the post URL itself and resolves it server-side, so
  // there is no id to extract. Encoding the whole URL into one parameter is also
  // what keeps this safe — nothing from the input lands outside a query value.
  const embedUrl = new URL('https://www.facebook.com/plugins/video.php');
  embedUrl.searchParams.set('href', cleaned.toString());
  embedUrl.searchParams.set('show_text', 'false');

  return {
    provider: VideoProvider.FACEBOOK,
    url: cleaned.toString(),
    embedUrl: embedUrl.toString(),
  };
}

// ── entry points ─────────────────────────────────────────────────────────────

/**
 * Parses a pasted video URL. Throws a 400 GlobalError with an actionable message on
 * anything it cannot safely embed.
 */
export function parseVideoUrl(input: string): ParsedVideo {
  const trimmed = input.trim();
  if (!trimmed) throw appError('VIDEO_URL_EMPTY');

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw appError('VIDEO_URL_MALFORMED');
  }

  // The protocol check is the one that stops javascript:, data:, vbscript: and file:.
  // It comes before the host check because those schemes have no meaningful hostname.
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw appError('VIDEO_SCHEME_UNSUPPORTED');
  }

  const provider = HOST_PROVIDERS.get(url.hostname.toLowerCase());
  if (!provider) {
    throw appError('VIDEO_HOST_UNSUPPORTED');
  }

  switch (provider) {
    case VideoProvider.YOUTUBE:
      return parseYouTube(url);
    case VideoProvider.TIKTOK:
      return parseTikTok(url);
    case VideoProvider.FACEBOOK:
      return parseFacebook(url);
  }
}

/**
 * The poster image for a stored video, where one can be had without a network call.
 *
 * Only YouTube qualifies: its thumbnail lives at a fixed path keyed by the video id, so
 * it is pure derivation. TikTok needs an oEmbed round trip (see `video.thumbnail.ts`),
 * and Facebook publishes no thumbnail at all without a registered app token — verified
 * against `graph.facebook.com/oembed_video`, which returns `html` and `width` but no
 * `thumbnail_url` unauthenticated.
 *
 * Derived from the stored `embedUrl` rather than the pasted URL, because that value was
 * built by this module from a validated id — so the id is known-safe and there is no
 * second chance to smuggle anything in.
 */
export function youtubeThumbnailUrl(embedUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(embedUrl);
  } catch {
    return null;
  }

  if (parsed.hostname !== 'www.youtube-nocookie.com') return null;

  const id = parsed.pathname.split('/').filter(Boolean)[1];
  if (!id || !YOUTUBE_ID.test(id)) return null;

  /**
   * `mqdefault`, deliberately, out of five available sizes:
   *
   *   default        120×90    4:3, black bars baked in
   *   mqdefault      320×180   16:9, no bars, always present  ← this one
   *   hqdefault      480×360   4:3, black bars baked in
   *   sddefault      640×480   4:3, and often missing
   *   maxresdefault  1280×720  16:9, but 404s on anything never uploaded in HD
   *
   * The 4:3 variants letterbox a 16:9 video *inside the image file*, so they render with
   * their own black bars inside our 16:9 frame — bars on bars. `maxresdefault` is the
   * sharp one but its 404 leaves a hole. `mqdefault` is the only size that is both
   * correctly proportioned and guaranteed to exist; it is soft on a large frame, which
   * is a fair price for never being wrong.
   */
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}

/** Non-throwing variant, for callers that want to test a URL without handling an error. */
export function tryParseVideoUrl(input: string): ParsedVideo | null {
  try {
    return parseVideoUrl(input);
  } catch {
    return null;
  }
}

export function isSupportedVideoUrl(input: string): boolean {
  return tryParseVideoUrl(input) !== null;
}

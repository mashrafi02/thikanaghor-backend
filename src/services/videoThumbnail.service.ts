import { VideoProvider } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { youtubeThumbnailUrl } from '../utils/video.js';

/**
 * Poster images for embedded videos.
 *
 * Three providers, three different answers, established by testing each endpoint rather
 * than by reading docs:
 *
 *  • **YouTube** — pure derivation from the video id. No request, handled in the
 *    serializer so every list row carries it for free.
 *  • **TikTok** — its public oEmbed returns `thumbnail_url` plus real dimensions
 *    (576×1024 on the sample), with no API key. That needs one outbound request, which
 *    is what this service is for.
 *  • **Facebook** — returns no `thumbnail_url` without a registered app token. Nothing
 *    to fetch, so Facebook never reaches this code.
 *
 * **The lookup takes a stored video id, never a URL.** That is the whole security design:
 * the only thing that ever gets fetched is a `tiktok.com` URL this server itself built
 * and saved earlier, so no caller can point the request anywhere. An endpoint taking a
 * URL parameter would be a straightforward SSRF.
 */

const OEMBED_TIMEOUT_MS = 4000;
/** Long, because a video's poster does not change. Bounded so a deleted video's entry
 *  does not live forever in memory. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

export interface VideoThumbnail {
  thumbnailUrl: string;
  width: number | null;
  height: number | null;
}

interface CacheEntry {
  value: VideoThumbnail | null;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

function readCache(key: string): CacheEntry | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit;
}

function writeCache(key: string, value: VideoThumbnail | null): void {
  // Oldest-first eviction. A Map iterates in insertion order, so the first key is the
  // oldest — enough for a cache this size without pulling in an LRU dependency.
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

/** Exposed for tests; the cache is process-global otherwise. */
export function resetThumbnailCache(): void {
  cache.clear();
}

interface TikTokOEmbed {
  thumbnail_url?: unknown;
  thumbnail_width?: unknown;
  thumbnail_height?: unknown;
}

async function fetchTikTokThumbnail(videoUrl: string): Promise<VideoThumbnail | null> {
  const endpoint = new URL('https://www.tiktok.com/oembed');
  endpoint.searchParams.set('url', videoUrl);

  // Every failure path returns null rather than throwing: a missing poster is a cosmetic
  // shortfall, and it must never turn a property page into an error.
  try {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;

    const body = (await response.json()) as TikTokOEmbed;
    const url = typeof body.thumbnail_url === 'string' ? body.thumbnail_url : null;
    if (!url) return null;

    // The response is third-party data going into an <img src>. Only https is accepted,
    // so a `javascript:` or `data:` value cannot come back through this path.
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:') return null;

    const width = typeof body.thumbnail_width === 'number' ? body.thumbnail_width : null;
    const height = typeof body.thumbnail_height === 'number' ? body.thumbnail_height : null;

    return { thumbnailUrl: parsed.toString(), width, height };
  } catch {
    return null;
  }
}

/**
 * The poster for one stored video, or null when the provider does not publish one.
 *
 * Returns null for an unknown id too — the caller turns that into a 204, because a
 * missing poster and a missing video look the same to the UI and neither is an error
 * worth interrupting the page for.
 */
export async function getVideoThumbnail(videoId: string): Promise<VideoThumbnail | null> {
  const cached = readCache(videoId);
  if (cached) return cached.value;

  const video = await prisma.propertyVideo.findUnique({
    where: { id: videoId },
    select: { provider: true, url: true, embedUrl: true },
  });
  if (!video) return null;

  let result: VideoThumbnail | null = null;

  if (video.provider === VideoProvider.YOUTUBE) {
    const url = youtubeThumbnailUrl(video.embedUrl);
    result = url ? { thumbnailUrl: url, width: 480, height: 360 } : null;
  } else if (video.provider === VideoProvider.TIKTOK) {
    result = await fetchTikTokThumbnail(video.url);
  }

  writeCache(videoId, result);
  return result;
}

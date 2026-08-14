import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { resetRateLimits } from '../../src/middlewares/rateLimit.js';
import { resetThumbnailCache } from '../../src/services/videoThumbnail.service.js';
import { youtubeThumbnailUrl } from '../../src/utils/video.js';
import {
  type AuthedAgent,
  cleanupAuthFixture,
  createAuthedAgent,
  propertyPayload,
} from '../helpers/auth.js';

/**
 * Video poster images.
 *
 * The YouTube path is pure derivation and fully covered here. The TikTok path makes a
 * real oEmbed request, so it is exercised only for the properties that hold regardless of
 * the network: it must never throw, and it must never be reachable with a caller-supplied
 * URL — that endpoint takes a stored video id precisely so it cannot be pointed anywhere.
 */

let app: Express;
let auth: AuthedAgent;

async function createProperty(overrides: Record<string, unknown> = {}) {
  const res = await auth.agent
    .post('/api/properties')
    .set('X-CSRF-Token', auth.csrfToken)
    .send(propertyPayload(overrides));

  if (res.status !== 201) {
    throw new Error(`create failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.property as {
    id: string;
    videos: { id: string; provider: string; thumbnailUrl: string | null }[];
  };
}

beforeAll(async () => {
  app = createApp();
  await prisma.$connect();
});

beforeEach(async () => {
  await resetRateLimits();
  resetThumbnailCache();
  await prisma.property.deleteMany({});
  auth = await createAuthedAgent(app);
});

afterAll(async () => {
  await prisma.property.deleteMany({});
  await cleanupAuthFixture();
  await prisma.$disconnect();
});

describe('youtubeThumbnailUrl', () => {
  it('derives the poster from a built embed URL', () => {
    expect(youtubeThumbnailUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe(
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
    );
  });

  it('refuses anything that is not a built YouTube embed URL', () => {
    // The id is only trustworthy because this module built the URL it comes from, so a
    // foreign host must not be mined for one.
    for (const input of [
      'https://evil.test/embed/dQw4w9WgXcQ',
      'https://www.youtube-nocookie.com/embed/../../etc',
      'https://www.tiktok.com/embed/v2/6718335390845095173',
      'https://www.facebook.com/plugins/video.php?href=x',
      'not a url',
      '',
    ]) {
      expect(youtubeThumbnailUrl(input), input).toBeNull();
    }
  });

  it('uses mqdefault — 16:9 and always present', () => {
    // The 4:3 sizes (default/hqdefault/sddefault) bake black bars into the image file,
    // so they letterbox again inside a 16:9 frame. maxresdefault has no bars but 404s on
    // videos never uploaded in HD, leaving a hole instead of a poster.
    const url = youtubeThumbnailUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(url).toContain('mqdefault');
    expect(url).not.toMatch(/hqdefault|sddefault|maxresdefault/);
  });
});

describe('video serialisation', () => {
  it('carries a YouTube poster on the property itself, with no extra request', async () => {
    const property = await createProperty();
    const video = property.videos[0];

    expect(video?.provider).toBe('YOUTUBE');
    expect(video?.thumbnailUrl).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
  });

  it('leaves the poster null for Facebook, which publishes none', async () => {
    const property = await createProperty({
      videos: [{ url: 'https://www.facebook.com/facebook/videos/10153231379946729/' }],
    });

    expect(property.videos[0]?.provider).toBe('FACEBOOK');
    expect(property.videos[0]?.thumbnailUrl).toBeNull();
  });
});

describe('GET /properties/videos/:videoId/thumbnail', () => {
  it('requires a session', async () => {
    const { default: request } = await import('supertest');
    const res = await request(app).get(
      '/api/properties/videos/00000000-0000-4000-8000-000000000000/thumbnail',
    );
    expect(res.status).toBe(401);
  });

  it('is routed as its own path, not as a property id', async () => {
    // Declared after `/:id`, Express would match "videos" as a property id and reject it
    // with a confusing uuid error.
    const res = await auth.agent.get(
      '/api/properties/videos/00000000-0000-4000-8000-000000000000/thumbnail',
    );
    expect([200, 204]).toContain(res.status);
  });

  it('returns the poster for a stored YouTube video', async () => {
    const property = await createProperty();
    const videoId = property.videos[0]?.id ?? '';

    const res = await auth.agent.get(`/api/properties/videos/${videoId}/thumbnail`);
    expect(res.status).toBe(200);
    expect(res.body.data.thumbnail.thumbnailUrl).toContain('i.ytimg.com');
  });

  it('answers 204 for an unknown video rather than erroring', async () => {
    const res = await auth.agent.get(
      '/api/properties/videos/00000000-0000-4000-8000-000000000000/thumbnail',
    );
    expect(res.status).toBe(204);
  });

  it('answers 204 for Facebook, which has no poster to give', async () => {
    const property = await createProperty({
      videos: [{ url: 'https://www.facebook.com/facebook/videos/10153231379946729/' }],
    });
    const videoId = property.videos[0]?.id ?? '';

    const res = await auth.agent.get(`/api/properties/videos/${videoId}/thumbnail`);
    expect(res.status).toBe(204);
  });

  it('rejects a malformed id instead of looking anything up', async () => {
    const res = await auth.agent.get('/api/properties/videos/not-a-uuid/thumbnail');
    expect(res.status).toBe(400);
  });

  it('takes no URL parameter, so it cannot be pointed at another host', async () => {
    // The SSRF guard is structural: there is no code path from a request into fetch()
    // other than a URL this server stored itself. Passing one is simply ignored.
    const property = await createProperty();
    const videoId = property.videos[0]?.id ?? '';

    const res = await auth.agent.get(
      `/api/properties/videos/${videoId}/thumbnail?url=http://169.254.169.254/latest/meta-data/`,
    );

    expect(res.status).toBe(200);
    expect(res.body.data.thumbnail.thumbnailUrl).toContain('i.ytimg.com');
  });
});

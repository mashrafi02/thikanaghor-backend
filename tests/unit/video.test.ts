import { VideoProvider } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { parseVideoUrl, tryParseVideoUrl } from '../../src/utils/video.js';

describe('YouTube', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'dQw4w9WgXcQ'],
  ])('extracts the id from %s', (url, expectedId) => {
    const result = parseVideoUrl(url);
    expect(result.provider).toBe(VideoProvider.YOUTUBE);
    expect(result.externalId).toBe(expectedId);
    expect(result.embedUrl).toBe(`https://www.youtube-nocookie.com/embed/${expectedId}`);
  });

  it('uses the nocookie domain so embeds do not set tracking cookies', () => {
    expect(parseVideoUrl('https://youtu.be/dQw4w9WgXcQ').embedUrl).toContain(
      'youtube-nocookie.com',
    );
  });

  it('rejects a link with no video id', () => {
    expect(() => parseVideoUrl('https://www.youtube.com/')).toThrow(/video id/i);
    expect(() => parseVideoUrl('https://www.youtube.com/watch?v=tooshort')).toThrow(
      /video id/i,
    );
  });
});

describe('TikTok', () => {
  it('extracts the id from a full link', () => {
    const result = parseVideoUrl('https://www.tiktok.com/@someuser/video/7234567890123456789');
    expect(result.provider).toBe(VideoProvider.TIKTOK);
    expect(result.externalId).toBe('7234567890123456789');
    expect(result.embedUrl).toBe('https://www.tiktok.com/embed/v2/7234567890123456789');
  });

  it('strips app tracking parameters', () => {
    const result = parseVideoUrl(
      'https://www.tiktok.com/@user/video/7234567890123456789?is_from_webapp=1&sender_device=pc',
    );
    expect(result.url).not.toContain('is_from_webapp');
    expect(result.url).not.toContain('sender_device');
  });

  it('explains what to do with an unembeddable short link', () => {
    // Resolving these needs a network round-trip from inside a request handler.
    // Telling the user how to get the real link is better than doing that.
    expect(() => parseVideoUrl('https://vm.tiktok.com/ZMabcdefg/')).toThrow(/full link/i);
    expect(() => parseVideoUrl('https://vt.tiktok.com/ZSabcdefg/')).toThrow(/full link/i);
  });

  it('rejects a non-numeric video id', () => {
    expect(() => parseVideoUrl('https://www.tiktok.com/@user/video/notanid')).toThrow(
      /video id/i,
    );
  });
});

describe('Facebook', () => {
  it('builds a plugin embed from a post URL', () => {
    const source = 'https://www.facebook.com/somepage/videos/1234567890/';
    const result = parseVideoUrl(source);

    expect(result.provider).toBe(VideoProvider.FACEBOOK);
    expect(result.embedUrl).toContain('https://www.facebook.com/plugins/video.php');
    expect(result.embedUrl).toContain('show_text=false');
    // The original URL must arrive encoded inside the href parameter.
    expect(result.embedUrl).toContain(encodeURIComponent(source).replace(/%2F/g, '%2F'));
  });

  it('accepts watch links and mobile hosts', () => {
    expect(parseVideoUrl('https://www.facebook.com/watch/?v=1234567890').provider).toBe(
      VideoProvider.FACEBOOK,
    );
    expect(parseVideoUrl('https://m.facebook.com/somepage/videos/123/').provider).toBe(
      VideoProvider.FACEBOOK,
    );
    expect(parseVideoUrl('https://fb.watch/abc123XYZ/').provider).toBe(VideoProvider.FACEBOOK);
  });

  it('drops fbclid tracking from the stored URL', () => {
    const result = parseVideoUrl(
      'https://www.facebook.com/page/videos/123/?fbclid=IwAR0abcdef',
    );
    expect(result.url).not.toContain('fbclid');
  });
});

describe('hostile input', () => {
  // These are the cases that matter: embedUrl is written into an iframe src, so
  // anything reaching it must have come from the allow-list, not from the user.
  it.each([
    ['javascript:alert(document.cookie)'],
    ['JavaScript:alert(1)'],
    ['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['vbscript:msgbox(1)'],
    ['file:///etc/passwd'],
    ['about:blank'],
  ])('rejects the %s scheme', (url) => {
    expect(tryParseVideoUrl(url)).toBeNull();
  });

  it('rejects look-alike hostnames rather than suffix-matching', () => {
    expect(tryParseVideoUrl('https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(tryParseVideoUrl('https://notfacebook.com/video/1')).toBeNull();
    expect(tryParseVideoUrl('https://evil.test/www.tiktok.com/video/123')).toBeNull();
  });

  it('rejects an embed-looking URL on an unknown host', () => {
    expect(tryParseVideoUrl('https://evil.test/embed/dQw4w9WgXcQ')).toBeNull();
  });

  it('rejects malformed and empty input', () => {
    expect(tryParseVideoUrl('')).toBeNull();
    expect(tryParseVideoUrl('   ')).toBeNull();
    expect(tryParseVideoUrl('not a url')).toBeNull();
    expect(tryParseVideoUrl('www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it('does not let a crafted id break out of the embed URL', () => {
    // The id character class excludes everything that could terminate the attribute
    // or start a new one, so these fail extraction rather than producing a bad embed.
    expect(tryParseVideoUrl('https://youtu.be/"><script>alert(1)</script>')).toBeNull();
    expect(tryParseVideoUrl('https://www.youtube.com/watch?v=../../evil')).toBeNull();
  });

  it('never returns an embedUrl outside the three allowed hosts', () => {
    const allowed = [
      'https://www.youtube-nocookie.com/',
      'https://www.tiktok.com/',
      'https://www.facebook.com/',
    ];

    for (const url of [
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.tiktok.com/@u/video/7234567890123456789',
      'https://www.facebook.com/p/videos/1/',
    ]) {
      const parsed = parseVideoUrl(url);
      expect(allowed.some((prefix) => parsed.embedUrl.startsWith(prefix))).toBe(true);
    }
  });
});

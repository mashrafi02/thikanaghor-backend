import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { globalErrorHandler } from '../../src/controllers/error.controller.js';
import { appError } from '../../src/utils/globalError.js';

/**
 * Verifies the middleware chain itself, not any business logic: security headers,
 * CORS, the 404 envelope, body parsing limits and the shape of error responses.
 *
 * These run without a database. The health route is the one exception — it reports
 * 503 when Postgres is unreachable, which is exactly the behaviour asserted below.
 */

const app = createApp();

describe('security headers', () => {
  it('sets a locked-down CSP and removes the Express fingerprint', async () => {
    const res = await request(app).get('/api/health');

    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('echoes a request id on every response', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reuses a well-formed inbound request id', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const res = await request(app).get('/api/health').set('X-Request-Id', id);
    expect(res.headers['x-request-id']).toBe(id);
  });

  it('replaces a non-UUID inbound request id instead of reflecting it', async () => {
    // Node's HTTP client refuses to transmit a header containing CRLF, so true
    // header injection cannot be staged from here. What is testable — and what
    // actually protects the logs — is that arbitrary client text never survives
    // into the response header or into a log line.
    const hostile = '<script>alert(1)</script> OR 1=1';
    const res = await request(app).get('/api/health').set('X-Request-Id', hostile);

    expect(res.headers['x-request-id']).not.toBe(hostile);
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});

describe('CORS', () => {
  it('allows the configured origin with credentials', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');

    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('rejects an unknown origin', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');

    expect(res.status).toBe(403);
    expect(res.body.status).toBe('fail');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows requests with no Origin header (curl, server-to-server)', async () => {
    const res = await request(app).get('/api/health');
    expect([200, 503]).toContain(res.status);
  });
});

describe('404 handling', () => {
  it('returns the standard error envelope, not Express HTML', async () => {
    const res = await request(app).get('/api/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.type).toBe('application/json');
    expect(res.body).toMatchObject({
      status: 'fail',
      statusCode: 404,
      code: 'ROUTE_NOT_FOUND',
      message: expect.stringContaining('/api/does-not-exist'),
    });
    expect(res.body.requestId).toBeDefined();
  });
});

describe('body parsing', () => {
  it('rejects malformed JSON with a readable 400', async () => {
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{"broken": ');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BODY_INVALID_JSON');
  });

  it('rejects a body over the size limit with 413', async () => {
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(200_000) }));

    expect(res.status).toBe(413);
    expect(res.body.code).toBe('BODY_TOO_LARGE');
  });
});

describe('health', () => {
  it('reports 503 when the database is unreachable, not a misleading 200', async () => {
    const res = await request(app).get('/api/health');

    // Either state is valid depending on whether Postgres is running locally; what
    // matters is that the status code and the reported database state agree.
    if (res.body.data.database === 'up') {
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
    } else {
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('error');
    }
  });
});

describe('global error handler', () => {
  // A tiny app that throws on demand, so each error path can be exercised directly.
  const errorApp = express();
  errorApp.get('/global', (_req, _res, next) => next(appError('PROPERTY_NOT_FOUND')));
  errorApp.get('/conflict', (_req, _res, next) => next(appError('PROPERTY_ALREADY_CLOSED')));
  errorApp.get('/details', (_req, _res, next) =>
    next(
      appError(
        'VALIDATION_FAILED',
        { summary: 'title: Title is required' },
        {
          details: { title: ['Title is required'] },
        },
      ),
    ),
  );
  errorApp.get('/raw', () => {
    throw new Error('Unexpected internal failure with secret detail');
  });
  errorApp.use(globalErrorHandler);

  it('maps a GlobalError to its status, code and message', async () => {
    const res = await request(errorApp).get('/global');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      status: 'fail',
      statusCode: 404,
      code: 'PROPERTY_NOT_FOUND',
      message: 'Property not found',
    });
  });

  it('derives status and code from the registry, so they cannot drift', () => {
    // The registry is the single source of truth: a code always carries the same HTTP
    // status, whichever module raised it.
    expect(appError('PROPERTY_NOT_FOUND').statusCode).toBe(404);
    expect(appError('PROPERTY_ALREADY_CLOSED').statusCode).toBe(409);
    expect(appError('INTERNAL').statusCode).toBe(500);
  });

  it('classifies 4xx as fail and 5xx as error', () => {
    expect(appError('PROPERTY_NOT_FOUND').status).toBe('fail');
    expect(appError('PROPERTY_ALREADY_CLOSED').status).toBe('fail');
    expect(appError('INTERNAL').status).toBe('error');
  });

  it('sends params so the client can interpolate a translated sentence', async () => {
    const paramApp = express();
    paramApp.get('/locked', (_req, _res, next) =>
      next(appError('AUTH_ACCOUNT_LOCKED', { minutes: 15 })),
    );
    paramApp.use(globalErrorHandler);

    const res = await request(paramApp).get('/locked');
    expect(res.body.code).toBe('AUTH_ACCOUNT_LOCKED');
    expect(res.body.params).toEqual({ minutes: 15 });
    // The English message is still present as a fallback for logs and curl.
    expect(res.body.message).toMatch(/15 minutes/);
  });

  it('passes field-level details through for form highlighting', async () => {
    const res = await request(errorApp).get('/details');
    expect(res.body.details).toEqual({ title: ['Title is required'] });
  });

  it('turns an unexpected throw into a generic 500', async () => {
    const res = await request(errorApp).get('/raw');
    expect(res.status).toBe(500);
    expect(res.body.status).toBe('error');
    expect(res.body.code).toBe('INTERNAL');
    expect(res.body.message).toMatch(/Something went wrong/i);
  });
});

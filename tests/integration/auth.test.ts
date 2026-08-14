import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { prisma } from '../../src/config/prisma.js';
import { resetRateLimits } from '../../src/middlewares/rateLimit.js';
import { hashPassword } from '../../src/utils/password.js';

/**
 * End-to-end auth behaviour against a real database.
 *
 * These are the paths where a bug either locks the one user out of his own business
 * data, or lets someone else in — so they are tested against Postgres rather than
 * mocks.
 */

const TEST_EMAIL = 'auth-test@thikanaghor.test';
const TEST_PASSWORD = 'correct-horse-battery-staple';
const TEST_NAME = 'Auth Test User';

let app: Express;
let userId: string;

/** Logs in and returns the cookie jar plus CSRF token, the way a browser would hold them. */
async function loginAgent(password = TEST_PASSWORD) {
  const agent = request.agent(app);

  const csrfRes = await agent.get('/api/auth/csrf');
  const csrfToken = csrfRes.body.data.csrfToken as string;

  const loginRes = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrfToken)
    .send({ email: TEST_EMAIL, password });

  // The token is rotated on login, so use the fresh one for subsequent mutations.
  const freshCsrf = (loginRes.body.data?.csrfToken as string | undefined) ?? csrfToken;

  return { agent, res: loginRes, csrfToken: freshCsrf };
}

beforeAll(async () => {
  app = createApp();
  await prisma.$connect();
});

beforeEach(async () => {
  // Rate-limit counters are per-process and would otherwise accumulate across cases,
  // failing later tests with a 429 that has nothing to do with what they assert.
  // The limiter itself is exercised in its own test below.
  await resetRateLimits();

  // Rebuild the user from scratch each test so lockout counters never leak across.
  await prisma.user.deleteMany({ where: { email: TEST_EMAIL } });
  const user = await prisma.user.create({
    data: {
      email: TEST_EMAIL,
      name: TEST_NAME,
      passwordHash: await hashPassword(TEST_PASSWORD),
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: TEST_EMAIL } });
  await prisma.$disconnect();
});

describe('CSRF', () => {
  it('issues a token and sets a readable cookie', async () => {
    const res = await request(app).get('/api/auth/csrf');

    expect(res.status).toBe(200);
    expect(res.body.data.csrfToken).toBeTypeOf('string');

    const cookies = res.headers['set-cookie'] as unknown as string[];
    const csrfCookie = cookies.find((c) => c.startsWith(env.csrfCookieName));
    expect(csrfCookie).toBeDefined();
    // Must be readable by JS — the double-submit pattern depends on it.
    expect(csrfCookie).not.toContain('HttpOnly');
  });

  it('rejects a mutation with no token', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/security token/i);
  });

  it('rejects a token that is not signed by this server', async () => {
    const agent = request.agent(app);
    await agent.get('/api/auth/csrf');

    // A forged pair: attacker controls both halves but cannot produce our HMAC.
    const forged = 'attacker-nonce.attacker-signature';
    const res = await agent
      .post('/api/auth/login')
      .set('Cookie', `${env.csrfCookieName}=${forged}`)
      .set('X-CSRF-Token', forged)
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    expect(res.status).toBe(403);
  });

  it('rejects a header that does not match the cookie', async () => {
    const agent = request.agent(app);
    const csrfRes = await agent.get('/api/auth/csrf');
    const token = csrfRes.body.data.csrfToken as string;

    const res = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', `${token}tampered`)
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    expect(res.status).toBe(403);
  });

  it('does not require a token on safe methods', async () => {
    const res = await request(app).get('/api/auth/me');
    // 401 (not authenticated), not 403 (CSRF) — proving CSRF did not block the GET.
    expect(res.status).toBe(401);
  });
});

describe('login', () => {
  it('signs in with correct credentials and sets an httpOnly session cookie', async () => {
    const { res } = await loginAgent();

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(TEST_EMAIL);
    expect(res.body.data.user).not.toHaveProperty('passwordHash');

    const cookies = res.headers['set-cookie'] as unknown as string[];
    const sessionCookie = cookies.find((c) => c.startsWith(env.sessionCookieName));
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Path=/');
  });

  it('stores only a hash of the session token, never the token itself', async () => {
    const { res } = await loginAgent();
    const cookies = res.headers['set-cookie'] as unknown as string[];
    const raw = cookies
      .find((c) => c.startsWith(env.sessionCookieName))!
      .split('=')[1]!
      .split(';')[0]!;

    const sessions = await prisma.session.findMany({ where: { userId } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.tokenHash).not.toBe(raw);
    expect(sessions[0]!.tokenHash).toHaveLength(64); // sha256 hex
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');
    const token = body.data.csrfToken as string;

    const wrongPassword = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: 'definitely-not-the-password' });

    const unknownEmail = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: 'nobody@thikanaghor.test', password: 'definitely-not-the-password' });

    // Identical status and message: the response must not reveal which emails exist.
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.message).toBe(unknownEmail.body.message);
  });

  it('rejects a malformed email before touching the database', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');

    const res = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', body.data.csrfToken as string)
      .send({ email: 'not-an-email', password: TEST_PASSWORD });

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('email');
  });
});

describe('lockout', () => {
  it('locks the account after the configured number of failures', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');
    const token = body.data.csrfToken as string;

    for (let attempt = 0; attempt < env.LOGIN_MAX_ATTEMPTS; attempt += 1) {
      await agent
        .post('/api/auth/login')
        .set('X-CSRF-Token', token)
        .send({ email: TEST_EMAIL, password: `wrong-${String(attempt)}` });
    }

    // Even the correct password is refused while the lock holds.
    const res = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    expect(res.status).toBe(429);
    expect(res.body.message).toMatch(/too many/i);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user!.lockedUntil).not.toBeNull();
  });

  it('clears the failure counter on a successful login', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');
    const token = body.data.csrfToken as string;

    await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: 'wrong-once' });

    expect((await prisma.user.findUnique({ where: { id: userId } }))!.failedAttempts).toBe(1);

    await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user!.failedAttempts).toBe(0);
    expect(user!.lockedUntil).toBeNull();
  });
});

describe('session lifecycle', () => {
  it('authorises /me with the session cookie', async () => {
    const { agent } = await loginAgent();

    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(TEST_EMAIL);
  });

  it('refuses /me without one', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('invalidates the session immediately on logout', async () => {
    const { agent, csrfToken } = await loginAgent();

    expect((await agent.get('/api/auth/me')).status).toBe(200);

    const logout = await agent.post('/api/auth/logout').set('X-CSRF-Token', csrfToken);
    expect(logout.status).toBe(200);

    // The old cookie must be dead server-side, not merely cleared client-side.
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    const session = await prisma.session.findFirst({ where: { userId } });
    expect(session!.revokedAt).not.toBeNull();
  });

  it('rejects a made-up session token', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `${env.sessionCookieName}=completely-made-up-token`);

    expect(res.status).toBe(401);
  });

  it('lists active sessions without exposing the token hash', async () => {
    const { agent } = await loginAgent();

    const res = await agent.get('/api/auth/sessions');
    expect(res.status).toBe(200);
    expect(res.body.data.sessions).toHaveLength(1);
    expect(res.body.data.sessions[0]).not.toHaveProperty('tokenHash');
    expect(res.body.data.sessions[0].isCurrent).toBe(true);
  });

  it('revokes other sessions but keeps the current one alive', async () => {
    const first = await loginAgent();
    const second = await loginAgent();

    expect(await prisma.session.count({ where: { userId, revokedAt: null } })).toBe(2);

    const res = await second.agent
      .delete('/api/auth/sessions')
      .set('X-CSRF-Token', second.csrfToken);

    expect(res.status).toBe(200);
    expect(res.body.data.revokedSessions).toBe(1);

    expect((await second.agent.get('/api/auth/me')).status).toBe(200);
    expect((await first.agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('password change', () => {
  it('changes the password and signs other devices out', async () => {
    const other = await loginAgent();
    const current = await loginAgent();

    const res = await current.agent
      .patch('/api/auth/password')
      .set('X-CSRF-Token', current.csrfToken)
      .send({
        currentPassword: TEST_PASSWORD,
        newPassword: 'a-brand-new-password-99',
        confirmPassword: 'a-brand-new-password-99',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.signedOutSessions).toBe(1);

    // The session is rotated rather than preserved: the caller keeps working because
    // they were handed a new cookie, while every other device is signed out.
    expect((await current.agent.get('/api/auth/me')).status).toBe(200);
    expect((await other.agent.get('/api/auth/me')).status).toBe(401);

    // And the new password is the one that works.
    const relogin = await loginAgent('a-brand-new-password-99');
    expect(relogin.res.status).toBe(200);
  });

  it('rotates the session token, so the pre-change cookie is dead', async () => {
    const { agent, csrfToken } = await loginAgent();

    const before = await prisma.session.findFirstOrThrow({ where: { userId } });

    await agent.patch('/api/auth/password').set('X-CSRF-Token', csrfToken).send({
      currentPassword: TEST_PASSWORD,
      newPassword: 'a-brand-new-password-99',
      confirmPassword: 'a-brand-new-password-99',
    });

    // The original session row is revoked, and a different one now serves the caller.
    const after = await prisma.session.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.revokedAt).not.toBeNull();

    const live = await prisma.session.findMany({ where: { userId, revokedAt: null } });
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(before.id);
  });

  it('refuses a wrong current password', async () => {
    const { agent, csrfToken } = await loginAgent();

    const res = await agent.patch('/api/auth/password').set('X-CSRF-Token', csrfToken).send({
      currentPassword: 'not-the-current-one',
      newPassword: 'a-brand-new-password-99',
      confirmPassword: 'a-brand-new-password-99',
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/current password/i);
  });

  it('requires the confirmation to match', async () => {
    const { agent, csrfToken } = await loginAgent();

    const res = await agent.patch('/api/auth/password').set('X-CSRF-Token', csrfToken).send({
      currentPassword: TEST_PASSWORD,
      newPassword: 'a-brand-new-password-99',
      confirmPassword: 'something-else-entirely',
    });

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('confirmPassword');
  });

  it('enforces a minimum length on the new password', async () => {
    const { agent, csrfToken } = await loginAgent();

    const res = await agent.patch('/api/auth/password').set('X-CSRF-Token', csrfToken).send({
      currentPassword: TEST_PASSWORD,
      newPassword: 'short',
      confirmPassword: 'short',
    });

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('newPassword');
  });
});

describe('rate limiting', () => {
  it('throttles repeated login attempts from one address', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');
    const token = body.data.csrfToken as string;

    // The IP limiter allows LOGIN_MAX_ATTEMPTS * 2 failures per window. Going past it
    // must produce a 429 from the limiter, independently of the per-account lockout.
    const statuses: number[] = [];
    for (let attempt = 0; attempt < env.LOGIN_MAX_ATTEMPTS * 2 + 2; attempt += 1) {
      const res = await agent
        .post('/api/auth/login')
        .set('X-CSRF-Token', token)
        .send({ email: `nobody-${String(attempt)}@thikanaghor.test`, password: 'wrong' });
      statuses.push(res.status);
    }

    expect(statuses).toContain(429);
    // Unknown emails, so the per-account lockout never engages — this 429 is the
    // network-level limiter doing its job.
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('audit trail', () => {
  it('records logins and failures without storing credentials', async () => {
    const agent = request.agent(app);
    const { body } = await agent.get('/api/auth/csrf');
    const token = body.data.csrfToken as string;

    await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: 'wrong-password' });

    await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

    const logs = await prisma.auditLog.findMany({
      where: { entityId: userId },
      orderBy: { createdAt: 'asc' },
    });

    expect(logs.map((l) => l.action)).toEqual(['LOGIN_FAILED', 'LOGIN']);
    // Nothing password-shaped may ever land in the audit table.
    expect(JSON.stringify(logs)).not.toContain(TEST_PASSWORD);
    expect(JSON.stringify(logs)).not.toContain('wrong-password');
  });
});

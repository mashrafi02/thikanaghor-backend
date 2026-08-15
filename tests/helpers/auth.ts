import type { Express } from 'express';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { prisma } from '../../src/config/prisma.js';
import { hashPassword } from '../../src/utils/password.js';

/**
 * Shared test login helper.
 *
 * Every protected-route test needs an authenticated agent holding both the session
 * cookie and a matching CSRF token, so building that lives here rather than being
 * copied into each suite.
 */

export const TEST_EMAIL = 'fixture@thikanaghor.test';
export const TEST_PASSWORD = 'fixture-password-12345';

export interface AuthedAgent {
  agent: TestAgent;
  csrfToken: string;
  userId: string;
}

/** Creates (or resets) the fixture user and returns a logged-in agent. */
export async function createAuthedAgent(app: Express): Promise<AuthedAgent> {
  await prisma.user.deleteMany({ where: { email: TEST_EMAIL } });

  const user = await prisma.user.create({
    data: {
      email: TEST_EMAIL,
      name: 'Fixture User',
      passwordHash: await hashPassword(TEST_PASSWORD),
    },
  });

  const agent = request.agent(app);

  const csrfRes = await agent.get('/api/auth/csrf');
  const initialToken = csrfRes.body.data.csrfToken as string;

  const loginRes = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', initialToken)
    .send({ email: TEST_EMAIL, password: TEST_PASSWORD });

  if (loginRes.status !== 200) {
    throw new Error(`Test login failed: ${loginRes.status} ${JSON.stringify(loginRes.body)}`);
  }

  // The token is rotated on login; the fresh one is the valid one from here on.
  const csrfToken = (loginRes.body.data?.csrfToken as string | undefined) ?? initialToken;

  return { agent, csrfToken, userId: user.id };
}

export async function cleanupAuthFixture(): Promise<void> {
  await prisma.user.deleteMany({ where: { email: TEST_EMAIL } });
}

/** A valid create-property payload. Override any field per test. */
export function propertyPayload(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Bashundhara R/A — 5 Katha Plot',
    contactName: 'Rahim Uddin',
    phones: [{ number: '01712345678' }],
    type: 'LAND',
    askingPrice: '5000000',
    commissionRate: '2.00',
    area: 5,
    areaUnit: 'KATHA',
    district: 'Dhaka',
    division: 'Dhaka',
    areaName: 'Bashundhara R/A',
    videos: [{ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Site tour' }],
    ...overrides,
  };
}

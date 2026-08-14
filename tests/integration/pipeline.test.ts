import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { resetRateLimits } from '../../src/middlewares/rateLimit.js';
import {
  type AuthedAgent,
  cleanupAuthFixture,
  createAuthedAgent,
  propertyPayload,
} from '../helpers/auth.js';

/**
 * The Kanban board endpoint.
 *
 * The two things worth testing here are the ones a frontend cannot check for itself:
 * that the column sums are exact (they are money, so a float would be a real bug, not a
 * rounding nit), and that `/properties/pipeline` is not swallowed by `/properties/:id`.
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
  return res.body.data.property as { id: string };
}

async function setStatus(id: string, status: string) {
  const res = await auth.agent
    .patch(`/api/properties/${id}/status`)
    .set('X-CSRF-Token', auth.csrfToken)
    .send({ status });

  if (res.status !== 200) {
    throw new Error(`status ${status} failed: ${JSON.stringify(res.body)}`);
  }
}

async function getPipeline() {
  const res = await auth.agent.get('/api/properties/pipeline');
  expect(res.status).toBe(200);
  return res.body.data as {
    columns: {
      status: string;
      count: number;
      totalValue: string;
      projectedCommission: string;
      allowedNextStatuses: string[];
      truncated: boolean;
    }[];
    items: Record<
      string,
      { id: string; daysInCurrentStatus: number | null; isStale: boolean }[]
    >;
  };
}

async function clearProperties() {
  await prisma.property.deleteMany({});
  await prisma.buyer.deleteMany({});
}

beforeAll(async () => {
  app = createApp();
  await prisma.$connect();
});

beforeEach(async () => {
  await resetRateLimits();
  await clearProperties();
  auth = await createAuthedAgent(app);
});

afterAll(async () => {
  await clearProperties();
  await cleanupAuthFixture();
  await prisma.$disconnect();
});

describe('GET /properties/pipeline', () => {
  it('requires a session', async () => {
    const { default: request } = await import('supertest');
    const res = await request(app).get('/api/properties/pipeline');
    expect(res.status).toBe(401);
  });

  it('is routed as its own path, not as a property id', async () => {
    // The regression this guards: declared after `/:id`, Express matches "pipeline" as
    // an id and the uuid validator returns 400 with a message about a malformed uuid.
    const res = await auth.agent.get('/api/properties/pipeline');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('columns');
  });

  it('returns the five active stages, in pipeline order, even when empty', async () => {
    const { columns, items } = await getPipeline();

    expect(columns.map((column) => column.status)).toEqual([
      'NEW',
      'CONTACTED',
      'VISIT_SCHEDULED',
      'NEGOTIATING',
      'AGREEMENT',
    ]);
    // An empty column must still be present — a Kanban board that hides its empty
    // stages has no shape to read.
    expect(columns.every((column) => column.count === 0)).toBe(true);
    expect(Object.keys(items)).toHaveLength(5);
  });

  it('excludes closed and on-hold deals', async () => {
    const active = await createProperty();
    const held = await createProperty({ title: 'On hold' });
    const lost = await createProperty({ title: 'Lost' });

    await setStatus(held.id, 'ON_HOLD');
    await setStatus(lost.id, 'CLOSED_LOST');

    const { columns, items } = await getPipeline();
    const ids = Object.values(items)
      .flat()
      .map((item) => item.id);

    expect(ids).toEqual([active.id]);
    expect(columns.reduce((total, column) => total + column.count, 0)).toBe(1);
  });

  it('sums each column exactly, without float error', async () => {
    // Values chosen because they are the classic float trap: 0.1 + 0.2 !== 0.3, and
    // these sum to a figure JS cannot represent by adding the parts as numbers.
    await createProperty({ askingPrice: '1000000.10', commissionRate: '2.00' });
    await createProperty({ askingPrice: '2000000.20', commissionRate: '2.00' });

    const { columns } = await getPipeline();
    const newColumn = columns.find((column) => column.status === 'NEW');

    expect(newColumn?.count).toBe(2);
    expect(newColumn?.totalValue).toBe('3000000.30');
    // 2% of 3000000.30 — computed per row then summed, as the UI would show it.
    expect(newColumn?.projectedCommission).toBe('60000.01');
  });

  it('reports the sums as strings, never numbers', async () => {
    await createProperty({ askingPrice: '5000000' });

    const { columns } = await getPipeline();
    for (const column of columns) {
      expect(typeof column.totalValue).toBe('string');
      expect(typeof column.projectedCommission).toBe('string');
    }
  });

  it('carries the transition map each column allows', async () => {
    const { columns } = await getPipeline();
    const newColumn = columns.find((column) => column.status === 'NEW');
    const agreement = columns.find((column) => column.status === 'AGREEMENT');

    expect(newColumn?.allowedNextStatuses).toEqual(['CONTACTED', 'ON_HOLD', 'CLOSED_LOST']);
    // CLOSED_WON is reachable only through /close, so it must never appear here — a
    // board offering it as a drop target would build a request the API always rejects.
    for (const column of columns) {
      expect(column.allowedNextStatuses).not.toContain('CLOSED_WON');
    }
    expect(agreement?.allowedNextStatuses).toContain('NEGOTIATING');
  });

  it('places each card in its own stage column', async () => {
    const first = await createProperty({ title: 'Still new' });
    const second = await createProperty({ title: 'Being negotiated' });

    await setStatus(second.id, 'CONTACTED');
    await setStatus(second.id, 'NEGOTIATING');

    const { columns, items } = await getPipeline();

    expect(items['NEW']?.map((item) => item.id)).toEqual([first.id]);
    expect(items['NEGOTIATING']?.map((item) => item.id)).toEqual([second.id]);
    expect(columns.find((column) => column.status === 'CONTACTED')?.count).toBe(0);
  });

  it('reports how long each card has sat in its stage', async () => {
    await createProperty();
    const { items } = await getPipeline();

    const card = items['NEW']?.[0];
    expect(card?.daysInCurrentStatus).toBe(0);
    // Freshly created, so nowhere near the stale cutoff.
    expect(card?.isStale).toBe(false);
  });

  it('flags a card whose last status change predates the stale cutoff', async () => {
    const property = await createProperty();
    const longAgo = new Date(Date.now() - 60 * 86_400_000);

    await prisma.statusEvent.updateMany({
      where: { propertyId: property.id },
      data: { createdAt: longAgo },
    });

    const { items } = await getPipeline();
    const card = items['NEW']?.[0];

    expect(card?.isStale).toBe(true);
    expect(card?.daysInCurrentStatus).toBeGreaterThanOrEqual(59);
  });
});

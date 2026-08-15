import { PropertyStatus, PropertyType } from '@prisma/client';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { resetRateLimits } from '../../src/middlewares/rateLimit.js';
import { type AuthedAgent, cleanupAuthFixture, createAuthedAgent } from '../helpers/auth.js';

/**
 * Dashboard aggregates, checked against hand-calculated figures.
 *
 * Rows are inserted directly rather than through the API: these tests need deals
 * closed in specific past months, which the API deliberately will not let you fake.
 */

let app: Express;
let auth: AuthedAgent;

function monthsAgo(months: number, day = 15): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, day));
}

interface SeedOptions {
  status?: PropertyStatus;
  askingPrice?: string;
  commissionRate?: string;
  commissionAmount?: string | null;
  commissionReceived?: boolean;
  closedAt?: Date | null;
  createdAt?: Date;
  type?: PropertyType;
  statusEventAt?: Date;
}

let seedCounter = 0;

async function seedProperty(options: SeedOptions = {}) {
  seedCounter += 1;

  const property = await prisma.property.create({
    data: {
      title: `Seed property ${String(seedCounter)}`,
      contactName: 'Seed Contact',
      phones: { create: [{ number: '+8801712345678', sortOrder: 0 }] },
      type: options.type ?? PropertyType.LAND,
      status: options.status ?? PropertyStatus.NEW,
      askingPrice: options.askingPrice ?? '5000000',
      commissionRate: options.commissionRate ?? '2.00',
      commissionAmount: options.commissionAmount ?? null,
      commissionReceived: options.commissionReceived ?? false,
      closedAt: options.closedAt ?? null,
      ...(options.createdAt && { createdAt: options.createdAt }),
    },
  });

  await prisma.statusEvent.create({
    data: {
      propertyId: property.id,
      toStatus: property.status,
      ...(options.statusEventAt && { createdAt: options.statusEventAt }),
    },
  });

  return property;
}

async function clearData() {
  await prisma.property.deleteMany({});
  await prisma.buyer.deleteMany({});
}

beforeAll(async () => {
  app = createApp();
  await prisma.$connect();
});

beforeEach(async () => {
  await resetRateLimits();
  await clearData();
  auth = await createAuthedAgent(app);
});

afterAll(async () => {
  await clearData();
  await cleanupAuthFixture();
  await prisma.$disconnect();
});

describe('authorisation', () => {
  it('requires a session for every dashboard route', async () => {
    const { default: request } = await import('supertest');

    for (const path of ['stats', 'timeseries', 'distribution', 'attention']) {
      expect((await request(app).get(`/api/dashboard/${path}`)).status).toBe(401);
    }
    expect((await request(app).get('/api/settings')).status).toBe(401);
  });
});

describe('stats', () => {
  it('returns zeros rather than nulls on an empty database', async () => {
    const res = await auth.agent.get('/api/dashboard/stats');

    expect(res.status).toBe(200);
    const { stats } = res.body.data;

    expect(stats.properties.total).toBe(0);
    expect(stats.earnings.total).toBe('0.00');
    expect(stats.earnings.received).toBe('0.00');
    expect(stats.pipeline.projectedCommission).toBe('0.00');
    // No conclusion yet is "no data", not 0% — 0% would read as failure.
    expect(stats.performance.conversionRate).toBeNull();
    expect(stats.performance.avgDaysToClose).toBeNull();
  });

  it('splits earnings into received and pending', async () => {
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '100000',
      commissionReceived: true,
      closedAt: new Date(),
    });
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '60000',
      commissionReceived: false,
      closedAt: new Date(),
    });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    expect(stats.earnings.received).toBe('100000.00');
    expect(stats.earnings.pending).toBe('60000.00');
    expect(stats.earnings.total).toBe('160000.00');
  });

  it('projects pipeline commission from asking price × rate', async () => {
    await seedProperty({ askingPrice: '5000000', commissionRate: '2.00' }); // 100,000
    await seedProperty({ askingPrice: '8000000', commissionRate: '2.50' }); // 200,000
    // Closed deals are not pipeline.
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '50000',
      closedAt: new Date(),
    });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    expect(stats.pipeline.activeDeals).toBe(2);
    expect(stats.pipeline.projectedCommission).toBe('300000.00');
  });

  it('compares this month against last', async () => {
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '150000',
      closedAt: new Date(),
    });
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '100000',
      closedAt: monthsAgo(1),
    });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    expect(stats.earnings.thisMonth).toBe('150000.00');
    expect(stats.earnings.lastMonth).toBe('100000.00');
    expect(stats.earnings.monthChangePercent).toBe(50);
  });

  it('reports no percentage change when there is no baseline', async () => {
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '150000',
      closedAt: new Date(),
    });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    // "+100% vs a month with no earnings" would be true and misleading.
    expect(stats.earnings.lastMonth).toBe('0.00');
    expect(stats.earnings.monthChangePercent).toBeNull();
  });

  it('computes conversion rate from concluded deals only', async () => {
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '1',
      closedAt: new Date(),
    });
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '1',
      closedAt: new Date(),
    });
    await seedProperty({ status: PropertyStatus.CLOSED_LOST });
    // Still in flight — must not count against the rate.
    await seedProperty({ status: PropertyStatus.NEGOTIATING });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    // 2 won of 3 concluded.
    expect(stats.performance.conversionRate).toBeCloseTo(66.7, 1);
  });

  it('counts deals that have gone quiet', async () => {
    await seedProperty({
      status: PropertyStatus.NEGOTIATING,
      statusEventAt: new Date(Date.now() - 20 * 86_400_000),
    });
    await seedProperty({ status: PropertyStatus.NEGOTIATING, statusEventAt: new Date() });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;
    expect(stats.performance.staleDeals).toBe(1);
  });

  it('excludes soft-deleted records from every figure', async () => {
    const property = await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '100000',
      commissionReceived: true,
      closedAt: new Date(),
    });
    await prisma.property.update({
      where: { id: property.id },
      data: { deletedAt: new Date() },
    });

    const { stats } = (await auth.agent.get('/api/dashboard/stats')).body.data;

    expect(stats.properties.total).toBe(0);
    expect(stats.earnings.total).toBe('0.00');
  });
});

describe('timeseries', () => {
  it('returns one point per month including quiet ones', async () => {
    const res = await auth.agent.get('/api/dashboard/timeseries').query({ months: 6 });

    expect(res.status).toBe(200);
    // A missing month would make the chart misrepresent the shape of the year.
    expect(res.body.data.points).toHaveLength(6);
    expect(res.body.data.points[0].received).toBe('0.00');
  });

  it('buckets earnings into the month the deal closed', async () => {
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '100000',
      commissionReceived: true,
      closedAt: new Date(),
    });
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '75000',
      commissionReceived: false,
      closedAt: monthsAgo(2),
    });

    const points = (await auth.agent.get('/api/dashboard/timeseries').query({ months: 6 }))
      .body.data.points;

    const current = points.at(-1);
    expect(current.received).toBe('100000.00');
    expect(current.pending).toBe('0.00');
    expect(current.total).toBe('100000.00');
    expect(current.dealsClosed).toBe(1);

    const twoMonthsBack = points.at(-3);
    expect(twoMonthsBack.pending).toBe('75000.00');
    expect(twoMonthsBack.received).toBe('0.00');
  });

  it('counts properties added per month for the line chart', async () => {
    await seedProperty({ createdAt: new Date() });
    await seedProperty({ createdAt: new Date() });
    await seedProperty({ createdAt: monthsAgo(1) });

    const points = (await auth.agent.get('/api/dashboard/timeseries').query({ months: 3 }))
      .body.data.points;

    expect(points.at(-1).propertiesAdded).toBe(2);
    expect(points.at(-2).propertiesAdded).toBe(1);
  });

  it('does not inflate sums when both series have data in the same month', async () => {
    // The reason earnings and activity are two queries rather than one join: a single
    // statement joining both relationships would multiply rows and double the sums.
    await seedProperty({ createdAt: new Date() });
    await seedProperty({ createdAt: new Date() });
    await seedProperty({ createdAt: new Date() });
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      commissionAmount: '100000',
      commissionReceived: true,
      closedAt: new Date(),
      createdAt: new Date(),
    });

    const current = (
      await auth.agent.get('/api/dashboard/timeseries').query({ months: 3 })
    ).body.data.points.at(-1);

    expect(current.received).toBe('100000.00');
    expect(current.propertiesAdded).toBe(4);
    expect(current.dealsClosed).toBe(1);
  });

  it('rejects an out-of-range month count', async () => {
    expect(
      (await auth.agent.get('/api/dashboard/timeseries').query({ months: 500 })).status,
    ).toBe(400);
    expect(
      (await auth.agent.get('/api/dashboard/timeseries').query({ months: 0 })).status,
    ).toBe(400);
  });
});

describe('distribution', () => {
  it('groups by status and type for the pie chart', async () => {
    await seedProperty({ status: PropertyStatus.NEW, type: PropertyType.LAND });
    await seedProperty({ status: PropertyStatus.NEW, type: PropertyType.FLAT });
    await seedProperty({ status: PropertyStatus.NEGOTIATING, type: PropertyType.LAND });

    const res = await auth.agent.get('/api/dashboard/distribution');

    expect(res.status).toBe(200);
    expect(res.body.data.byStatus).toContainEqual({ key: 'NEW', count: 2 });
    expect(res.body.data.byStatus).toContainEqual({ key: 'NEGOTIATING', count: 1 });
    expect(res.body.data.byType).toContainEqual({ key: 'LAND', count: 2 });
  });

  it('returns empty arrays rather than failing on no data', async () => {
    const res = await auth.agent.get('/api/dashboard/distribution');
    expect(res.body.data.byStatus).toEqual([]);
    expect(res.body.data.byType).toEqual([]);
  });
});

describe('attention list', () => {
  it('surfaces active deals with no movement, oldest first', async () => {
    await seedProperty({
      status: PropertyStatus.NEGOTIATING,
      statusEventAt: new Date(Date.now() - 30 * 86_400_000),
    });
    await seedProperty({
      status: PropertyStatus.CONTACTED,
      statusEventAt: new Date(Date.now() - 20 * 86_400_000),
    });
    // Recent activity — not stale.
    await seedProperty({ status: PropertyStatus.NEGOTIATING, statusEventAt: new Date() });
    // Closed deals cannot go stale.
    await seedProperty({
      status: PropertyStatus.CLOSED_WON,
      closedAt: new Date(),
      statusEventAt: new Date(Date.now() - 60 * 86_400_000),
    });

    const res = await auth.agent.get('/api/dashboard/attention');

    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.items[0].daysSinceLastChange).toBeGreaterThanOrEqual(20);
  });

  it('honours the limit', async () => {
    for (let i = 0; i < 3; i += 1) {
      await seedProperty({
        status: PropertyStatus.NEGOTIATING,
        statusEventAt: new Date(Date.now() - 30 * 86_400_000),
      });
    }

    const res = await auth.agent.get('/api/dashboard/attention').query({ limit: 2 });
    expect(res.body.data.items).toHaveLength(2);
  });
});

describe('settings', () => {
  it('serves defaults even if the row was never seeded', async () => {
    await prisma.settings.deleteMany({});

    const res = await auth.agent.get('/api/settings');

    expect(res.status).toBe(200);
    expect(res.body.data.settings.defaultCommissionRate).toBe('2.00');
    expect(res.body.data.settings.currency).toBe('BDT');
  });

  it('updates the default commission rate', async () => {
    const res = await auth.agent
      .patch('/api/settings')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ defaultCommissionRate: '3.50' });

    expect(res.status).toBe(200);
    expect(res.body.data.settings.defaultCommissionRate).toBe('3.50');
  });

  it('does not rewrite the rate on deals already in flight', async () => {
    // Each property freezes its rate at creation, so renegotiating the default
    // cannot retroactively change what an in-progress deal is worth.
    const before = await seedProperty({ commissionRate: '2.00' });

    await auth.agent
      .patch('/api/settings')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ defaultCommissionRate: '5.00' });

    const after = await prisma.property.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.commissionRate.toFixed(2)).toBe('2.00');
  });

  it('rejects an out-of-range rate and an unsupported currency', async () => {
    expect(
      (
        await auth.agent
          .patch('/api/settings')
          .set('X-CSRF-Token', auth.csrfToken)
          .send({ defaultCommissionRate: '150' })
      ).status,
    ).toBe(400);

    expect(
      (
        await auth.agent
          .patch('/api/settings')
          .set('X-CSRF-Token', auth.csrfToken)
          .send({ currency: 'USD' })
      ).status,
    ).toBe(400);
  });

  afterAll(async () => {
    // Restore the seeded default for any suite that runs after this one.
    await prisma.settings.upsert({
      where: { id: 1 },
      update: { defaultCommissionRate: '2.00', currency: 'BDT', locale: 'bn' },
      create: { id: 1, defaultCommissionRate: '2.00', currency: 'BDT', locale: 'bn' },
    });
  });
});

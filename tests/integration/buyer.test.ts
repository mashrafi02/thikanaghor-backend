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

let app: Express;
let auth: AuthedAgent;

function buyerPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Jahangir Alam',
    phones: [{ number: '01812345678' }],
    budgetMin: '4000000',
    budgetMax: '6000000',
    preferredTypes: ['LAND'],
    preferredAreas: ['Bashundhara'],
    ...overrides,
  };
}

async function createBuyer(overrides: Record<string, unknown> = {}) {
  const res = await auth.agent
    .post('/api/buyers')
    .set('X-CSRF-Token', auth.csrfToken)
    .send(buyerPayload(overrides));

  if (res.status !== 201) {
    throw new Error(`create buyer failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.buyer;
}

async function createProperty(overrides: Record<string, unknown> = {}) {
  const res = await auth.agent
    .post('/api/properties')
    .set('X-CSRF-Token', auth.csrfToken)
    .send(propertyPayload(overrides));

  if (res.status !== 201) {
    throw new Error(`create property failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.property;
}

beforeAll(async () => {
  app = createApp();
  await prisma.$connect();
});

beforeEach(async () => {
  await resetRateLimits();
  await prisma.property.deleteMany({});
  await prisma.buyer.deleteMany({});
  auth = await createAuthedAgent(app);
});

afterAll(async () => {
  await prisma.property.deleteMany({});
  await prisma.buyer.deleteMany({});
  await cleanupAuthFixture();
  await prisma.$disconnect();
});

describe('buyer CRUD', () => {
  it('creates a buyer with normalised phone and string budgets', async () => {
    const buyer = await createBuyer({ phones: [{ number: '০১৮১২-৩৪৫৬৭৮' }] });

    expect(buyer.phones[0].number).toBe('+8801812345678');
    expect(buyer.phones[0].display).toBe('01812-345678');
    expect(buyer.budgetMin).toBe('4000000.00');
    expect(buyer.budgetMax).toBe('6000000.00');
    expect(buyer.status).toBe('ACTIVE');
  });

  it('rejects a maximum budget below the minimum', async () => {
    const res = await auth.agent
      .post('/api/buyers')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(buyerPayload({ budgetMin: '9000000', budgetMax: '3000000' }));

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('budgetMax');
  });

  it('updates without disturbing untouched fields', async () => {
    const buyer = await createBuyer();

    const res = await auth.agent
      .patch(`/api/buyers/${buyer.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ notes: 'Wants to move before Eid' });

    expect(res.status).toBe(200);
    expect(res.body.data.buyer.notes).toBe('Wants to move before Eid');
    expect(res.body.data.buyer.budgetMax).toBe('6000000.00');
  });

  it('searches by name and partial phone', async () => {
    await createBuyer({ name: 'Jahangir Alam', phones: [{ number: '01812345678' }] });
    await createBuyer({ name: 'Selina Begum', phones: [{ number: '01912345678' }] });

    expect(
      (await auth.agent.get('/api/buyers').query({ q: 'Selina' })).body.data.items,
    ).toHaveLength(1);
    expect(
      (await auth.agent.get('/api/buyers').query({ q: '01812' })).body.data.items,
    ).toHaveLength(1);
  });

  it('soft deletes and restores', async () => {
    const buyer = await createBuyer();

    await auth.agent.delete(`/api/buyers/${buyer.id}`).set('X-CSRF-Token', auth.csrfToken);
    expect((await auth.agent.get('/api/buyers')).body.data.items).toHaveLength(0);

    const row = await prisma.buyer.findUnique({ where: { id: buyer.id } });
    expect(row!.deletedAt).not.toBeNull();

    await auth.agent
      .post(`/api/buyers/${buyer.id}/restore`)
      .set('X-CSRF-Token', auth.csrfToken);
    expect((await auth.agent.get('/api/buyers')).body.data.items).toHaveLength(1);
  });
});

describe('inquiries', () => {
  it('links a buyer to a property and promotes the buyer to MATCHED', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    const res = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    expect(res.status).toBe(201);
    expect(res.body.data.inquiry.status).toBe('INTERESTED');
    expect(res.body.data.inquiry.buyer.status).toBe('MATCHED');
  });

  it('refuses to link the same pair twice, with a readable message', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    const second = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    expect(second.status).toBe(409);
    // Not a raw Prisma unique-constraint message.
    expect(second.body.message).toContain('Jahangir Alam');
    expect(second.body.message).not.toMatch(/P2002|constraint|unique/i);
  });

  it('404s for a property or buyer that does not exist', async () => {
    const buyer = await createBuyer();
    const missing = '11111111-2222-4333-8444-555555555555';

    const res = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: missing, buyerId: buyer.id });

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/property not found/i);
  });

  it('records an offer and a visit', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    const created = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    const res = await auth.agent
      .patch(`/api/inquiries/${created.body.data.inquiry.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'OFFER_MADE', offeredPrice: '4700000' });

    expect(res.status).toBe(200);
    expect(res.body.data.inquiry.status).toBe('OFFER_MADE');
    expect(res.body.data.inquiry.offeredPrice).toBe('4700000.00');
  });

  it('refuses to mark an inquiry WON directly', async () => {
    // Mirrors the property rule: WON is set by closing the deal, so a commission is
    // always recorded alongside it.
    const buyer = await createBuyer();
    const property = await createProperty();

    const created = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    const res = await auth.agent
      .patch(`/api/inquiries/${created.body.data.inquiry.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'WON' });

    expect(res.status).toBe(400);
  });

  it('shows the linked buyer on the property detail page', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    const res = await auth.agent.get(`/api/properties/${property.id}`);
    expect(res.body.data.property.inquiries).toHaveLength(1);
    expect(res.body.data.property.inquiries[0].buyer.name).toBe('Jahangir Alam');
  });

  it('marks the winning inquiry when the deal closes with a buyer', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    for (const status of ['CONTACTED', 'NEGOTIATING', 'AGREEMENT']) {
      await auth.agent
        .patch(`/api/properties/${property.id}/status`)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ status });
    }

    const res = await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '4800000', buyerId: buyer.id });

    expect(res.status).toBe(200);
    expect(res.body.data.property.inquiries[0].status).toBe('WON');

    const updatedBuyer = await prisma.buyer.findUnique({ where: { id: buyer.id } });
    expect(updatedBuyer!.status).toBe('CLOSED');
  });

  it('removes a link cleanly so the pair can be re-created', async () => {
    const buyer = await createBuyer();
    const property = await createProperty();

    const created = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    await auth.agent
      .delete(`/api/inquiries/${created.body.data.inquiry.id}`)
      .set('X-CSRF-Token', auth.csrfToken);

    // Hard delete rather than soft, precisely so this succeeds.
    const again = await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    expect(again.status).toBe(201);
  });
});

describe('matching', () => {
  it('scores and explains suggestions', async () => {
    const buyer = await createBuyer({
      budgetMin: '4000000',
      budgetMax: '6000000',
      preferredTypes: ['LAND'],
      preferredAreas: ['Bashundhara'],
    });

    const perfect = await createProperty({
      title: 'Perfect match',
      type: 'LAND',
      askingPrice: '5000000',
      areaName: 'Bashundhara R/A',
    });
    await createProperty({
      title: 'Wrong type, right price and area',
      type: 'FLAT',
      askingPrice: '5000000',
      areaName: 'Bashundhara R/A',
      contactPhone: '01912345678',
    });

    const res = await auth.agent.get(`/api/buyers/${buyer.id}/matches`);
    expect(res.status).toBe(200);

    const matches = res.body.data.matches;
    expect(matches[0].id).toBe(perfect.id);
    // within budget (40) + preferred type (30) + preferred area (30)
    expect(matches[0].matchScore).toBe(100);
    // Structured codes, not prose — the client renders them in the user's language.
    expect(matches[0].matchReasons).toContainEqual({ code: 'WITHIN_BUDGET' });
    expect(matches[0].matchReasons).toContainEqual({ code: 'PREFERRED_TYPE', value: 'LAND' });
    // The buyer's own spelling, not the lowercased comparison key.
    expect(matches[0].matchReasons).toContainEqual({
      code: 'PREFERRED_AREA',
      value: 'Bashundhara',
    });
    expect(matches[0].matchScore).toBeGreaterThan(matches[1].matchScore);
  });

  it('excludes properties already shown to this buyer', async () => {
    const buyer = await createBuyer();
    const property = await createProperty({ askingPrice: '5000000', type: 'LAND' });

    expect((await auth.agent.get(`/api/buyers/${buyer.id}/matches`)).body.data.total).toBe(1);

    await auth.agent
      .post('/api/inquiries')
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ propertyId: property.id, buyerId: buyer.id });

    expect((await auth.agent.get(`/api/buyers/${buyer.id}/matches`)).body.data.total).toBe(0);
  });

  it('excludes closed deals', async () => {
    const buyer = await createBuyer();
    const property = await createProperty({ askingPrice: '5000000', type: 'LAND' });

    await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'CLOSED_LOST' });

    expect((await auth.agent.get(`/api/buyers/${buyer.id}/matches`)).body.data.total).toBe(0);
  });

  it('allows a little headroom above the stated budget', async () => {
    const buyer = await createBuyer({ budgetMin: '4000000', budgetMax: '5000000' });

    // 4% over: worth showing, but scored lower than an exact fit.
    await createProperty({ title: 'Just over', askingPrice: '5200000', type: 'LAND' });
    // 40% over: not worth showing at all.
    await createProperty({
      title: 'Way over',
      askingPrice: '7000000',
      type: 'LAND',
      contactPhone: '01912345678',
    });

    const res = await auth.agent.get(`/api/buyers/${buyer.id}/matches`);
    const titles = res.body.data.matches.map((m: { title: string }) => m.title);

    expect(titles).toEqual(['Just over']);
    expect(res.body.data.matches[0].matchReasons).toContainEqual({ code: 'NEAR_BUDGET' });
  });

  it('still suggests sensibly when the buyer stated no preferences', async () => {
    const buyer = await createBuyer({
      preferredTypes: [],
      preferredAreas: [],
      budgetMin: undefined,
      budgetMax: undefined,
    });

    await createProperty({ askingPrice: '5000000' });

    const res = await auth.agent.get(`/api/buyers/${buyer.id}/matches`);
    // No stated preference is not treated as a mismatch.
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.matches[0].matchScore).toBeGreaterThan(0);
  });

  it('404s for a buyer that does not exist', async () => {
    const res = await auth.agent.get(
      '/api/buyers/11111111-2222-4333-8444-555555555555/matches',
    );
    expect(res.status).toBe(404);
  });
});

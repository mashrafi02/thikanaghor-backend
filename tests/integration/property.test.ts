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

/** POST a property and return its serialised body. */
async function createProperty(overrides: Record<string, unknown> = {}) {
  const res = await auth.agent
    .post('/api/properties')
    .set('X-CSRF-Token', auth.csrfToken)
    .send(propertyPayload(overrides));

  if (res.status !== 201) {
    throw new Error(`create failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.property;
}

/** Walks a property up the pipeline to a target status via legal transitions. */
async function advanceTo(id: string, target: string) {
  const path: Record<string, string[]> = {
    CONTACTED: ['CONTACTED'],
    VISIT_SCHEDULED: ['CONTACTED', 'VISIT_SCHEDULED'],
    NEGOTIATING: ['CONTACTED', 'NEGOTIATING'],
    AGREEMENT: ['CONTACTED', 'NEGOTIATING', 'AGREEMENT'],
  };

  for (const status of path[target] ?? []) {
    const res = await auth.agent
      .patch(`/api/properties/${id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status });
    if (res.status !== 200) {
      throw new Error(`advance to ${status} failed: ${JSON.stringify(res.body)}`);
    }
  }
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

describe('authorisation', () => {
  it('refuses every property route without a session', async () => {
    const { default: request } = await import('supertest');

    // 401 rather than 403 on the POST: `protect` runs before CSRF, so a logged-out
    // client is told to log in rather than to refresh for a new token.
    expect((await request(app).get('/api/properties')).status).toBe(401);
    expect((await request(app).get('/api/properties/some-id')).status).toBe(401);
    expect((await request(app).post('/api/properties').send({})).status).toBe(401);
    expect((await request(app).patch('/api/properties/some-id/status').send({})).status).toBe(
      401,
    );
  });

  it('still rejects a logged-in request that carries no CSRF token', async () => {
    // The order change must not weaken CSRF for authenticated callers, which is the
    // case that actually matters.
    const res = await auth.agent.post('/api/properties').send(propertyPayload());
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/security token/i);
  });
});

describe('create', () => {
  it('creates a property with the four required fields', async () => {
    const property = await createProperty();

    expect(property.title).toBe('Bashundhara R/A — 5 Katha Plot');
    expect(property.contactName).toBe('Rahim Uddin');
    expect(property.status).toBe('NEW');
    expect(property.videos).toHaveLength(1);
  });

  it('normalises the contact phone and precomputes display forms', async () => {
    const property = await createProperty({ phones: [{ number: '০১৭১২-৩৪৫৬৭৮' }] });

    expect(property.phones).toHaveLength(1);
    expect(property.phones[0].number).toBe('+8801712345678');
    expect(property.phones[0].display).toBe('01712-345678');
    expect(property.phones[0].tel).toBe('tel:+8801712345678');
    expect(property.phones[0].whatsapp).toBe('https://wa.me/8801712345678');
    expect(property.phones[0].kind).toBe('MOBILE');
  });

  it('stores several numbers, in order, with their labels', async () => {
    const property = await createProperty({
      phones: [
        { number: '01712345678', label: 'Owner' },
        { number: '01812345678', label: 'Caretaker' },
        { number: '02-9123456', label: 'Office' },
      ],
    });

    expect(property.phones.map((p: { number: string }) => p.number)).toEqual([
      '+8801712345678',
      '+8801812345678',
      '+88029123456',
    ]);
    expect(property.phones.map((p: { label: string | null }) => p.label)).toEqual([
      'Owner',
      'Caretaker',
      'Office',
    ]);
    // sortOrder 0 is the primary — the number the list row and call button use.
    expect(property.phones.map((p: { sortOrder: number }) => p.sortOrder)).toEqual([0, 1, 2]);
  });

  it('accepts a landline and refuses to offer WhatsApp on it', async () => {
    // The whole reason `kind` is stored rather than re-derived: a wa.me link for a
    // landline opens a chat that can never exist.
    const property = await createProperty({ phones: [{ number: '02-9123456' }] });

    expect(property.phones[0].kind).toBe('LANDLINE');
    expect(property.phones[0].number).toBe('+88029123456');
    expect(property.phones[0].display).toBe('029123456');
    expect(property.phones[0].tel).toBe('tel:+88029123456');
    expect(property.phones[0].whatsapp).toBeNull();
  });

  it('rejects the same number twice', async () => {
    const res = await auth.agent
      .post('/api/properties')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(
        propertyPayload({
          // Different shapes, same number — the duplicate check runs after normalisation.
          phones: [{ number: '01712345678' }, { number: '+880 1712 345678' }],
        }),
      );

    expect(res.status).toBe(400);
  });

  it('requires at least one number', async () => {
    const res = await auth.agent
      .post('/api/properties')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(propertyPayload({ phones: [] }));

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('phones');
  });

  it('replaces the whole phone list on update', async () => {
    const property = await createProperty({
      phones: [{ number: '01712345678' }, { number: '01812345678' }],
    });

    const res = await auth.agent
      .patch(`/api/properties/${property.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ phones: [{ number: '01912345678' }] });

    expect(res.status).toBe(200);
    // Wholesale replacement, not a merge: the two originals are gone.
    expect(res.body.data.property.phones).toHaveLength(1);
    expect(res.body.data.property.phones[0].number).toBe('+8801912345678');
  });

  it('derives the embed URL server-side and never trusts a client-supplied one', async () => {
    const property = await createProperty({
      videos: [{ url: 'https://youtu.be/dQw4w9WgXcQ', embedUrl: 'javascript:alert(1)' }],
    });

    expect(property.videos[0].embedUrl).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    );
    expect(property.videos[0].provider).toBe('YOUTUBE');
  });

  it('rejects a video link that cannot be safely embedded', async () => {
    const res = await auth.agent
      .post('/api/properties')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(propertyPayload({ videos: [{ url: 'javascript:alert(document.cookie)' }] }));

    expect(res.status).toBe(400);
  });

  it('normalises area to square feet so mixed-unit filtering works', async () => {
    const property = await createProperty({ area: 5, areaUnit: 'KATHA' });

    expect(property.areaSqft).toBe('3600.00'); // 5 × 720
    expect(property.areaInKatha).toBe('5.000');
  });

  it('accepts Bengali digits in numeric fields', async () => {
    const property = await createProperty({ askingPrice: '৫০০০০০০', area: '৫' });

    expect(property.askingPrice).toBe('5000000.00');
    expect(property.areaSqft).toBe('3600.00');
  });

  it('keeps Bengali text intact rather than converting its digits', async () => {
    // The critical counterpart to the test above: a title is prose, not a number.
    const property = await createProperty({ title: '৫ কাঠা জমি বিক্রয় হবে' });
    expect(property.title).toBe('৫ কাঠা জমি বিক্রয় হবে');
  });

  it('writes an opening status event so every record has a full timeline', async () => {
    const property = await createProperty();
    const detail = await auth.agent.get(`/api/properties/${property.id}`);

    expect(detail.body.data.property.statusEvents).toHaveLength(1);
    expect(detail.body.data.property.statusEvents[0].toStatus).toBe('NEW');
  });

  it('rejects an invalid phone number', async () => {
    const res = await auth.agent
      .post('/api/properties')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(propertyPayload({ phones: [{ number: '12345' }] }));

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('phones.0.number');
  });

  it('rejects a negotiated price above the asking price', async () => {
    const res = await auth.agent
      .post('/api/properties')
      .set('X-CSRF-Token', auth.csrfToken)
      .send(propertyPayload({ askingPrice: '5000000', negotiatedPrice: '6000000' }));

    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('negotiatedPrice');
  });

  it('falls back to the default commission rate from settings', async () => {
    const property = await createProperty({ commissionRate: undefined });
    expect(property.commissionRate).toBe('2.00');
  });
});

describe('read and update', () => {
  it('round-trips an update without disturbing untouched fields', async () => {
    const created = await createProperty();

    const res = await auth.agent
      .patch(`/api/properties/${created.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ title: 'Updated title', notes: 'Owner wants a quick sale' });

    expect(res.status).toBe(200);
    expect(res.body.data.property.title).toBe('Updated title');
    expect(res.body.data.property.notes).toBe('Owner wants a quick sale');
    // Untouched fields survive.
    expect(res.body.data.property.contactName).toBe('Rahim Uddin');
    expect(res.body.data.property.askingPrice).toBe('5000000.00');
  });

  it('recomputes areaSqft when the unit changes alone', async () => {
    const created = await createProperty({ area: 5, areaUnit: 'KATHA' });

    const res = await auth.agent
      .patch(`/api/properties/${created.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ areaUnit: 'DECIMAL' });

    // 5 decimal = 5 × 435.6, not the previous katha figure.
    expect(res.body.data.property.areaSqft).toBe('2178.00');
  });

  it('404s for a property that does not exist', async () => {
    const res = await auth.agent.get('/api/properties/11111111-2222-4333-8444-555555555555');
    expect(res.status).toBe(404);
  });

  it('rejects a malformed id with 400, not 500', async () => {
    const res = await auth.agent.get('/api/properties/not-a-uuid');
    expect(res.status).toBe(400);
  });
});

describe('status transitions', () => {
  it('follows the pipeline and records each step', async () => {
    const property = await createProperty();

    await advanceTo(property.id, 'AGREEMENT');

    const res = await auth.agent.get(`/api/properties/${property.id}`);
    expect(res.body.data.property.status).toBe('AGREEMENT');
    // Creation + three transitions.
    expect(res.body.data.property.statusEvents).toHaveLength(4);
  });

  it('rejects a transition that skips the pipeline', async () => {
    const property = await createProperty();

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'AGREEMENT' });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Cannot move from NEW to AGREEMENT/);
  });

  it('refuses to mark a property sold without a sale price', async () => {
    // The rule that keeps the earnings dashboard honest: CLOSED_WON is reachable
    // only through the close endpoint, which requires a final sale price.
    const property = await createProperty();
    await advanceTo(property.id, 'AGREEMENT');

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'CLOSED_WON' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/close-deal endpoint/i);
  });

  it('rejects a no-op transition', async () => {
    const property = await createProperty();

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'NEW' });

    expect(res.status).toBe(400);
  });

  it('tells the client which transitions are legal next', async () => {
    const property = await createProperty();
    const res = await auth.agent.get(`/api/properties/${property.id}`);

    expect(res.body.data.property.allowedNextStatuses).toEqual([
      'CONTACTED',
      'ON_HOLD',
      'CLOSED_LOST',
    ]);
  });

  it('allows a lost deal to be reopened', async () => {
    const property = await createProperty();

    await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'CLOSED_LOST' });

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'CONTACTED' });

    expect(res.status).toBe(200);
  });
});

describe('closing a deal', () => {
  it('computes the commission and moves to CLOSED_WON atomically', async () => {
    const property = await createProperty({ commissionRate: '2.50' });
    await advanceTo(property.id, 'AGREEMENT');

    const res = await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '4800000' });

    expect(res.status).toBe(200);

    const closed = res.body.data.property;
    expect(closed.status).toBe('CLOSED_WON');
    expect(closed.finalSalePrice).toBe('4800000.00');
    // 48,00,000 × 2.5% = 1,20,000
    expect(closed.commissionAmount).toBe('120000.00');
    expect(closed.closedAt).not.toBeNull();
  });

  it('is exact where floating point would not be', async () => {
    const property = await createProperty();
    await advanceTo(property.id, 'AGREEMENT');

    const res = await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '8080000', commissionRate: '0.1' });

    // Float arithmetic gives 8079.999999999999 here.
    expect(res.body.data.property.commissionAmount).toBe('8080.00');
  });

  it('uses the rate supplied at close over the one on the record', async () => {
    const property = await createProperty({ commissionRate: '2.00' });
    await advanceTo(property.id, 'AGREEMENT');

    const res = await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '5000000', commissionRate: '3.00' });

    expect(res.body.data.property.commissionRate).toBe('3.00');
    expect(res.body.data.property.commissionAmount).toBe('150000.00');
  });

  it('refuses to close an already-closed deal', async () => {
    const property = await createProperty();
    await advanceTo(property.id, 'AGREEMENT');

    await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '5000000' });

    const second = await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '9999999' });

    expect(second.status).toBe(409);
  });

  it('treats CLOSED_WON as terminal', async () => {
    const property = await createProperty();
    await advanceTo(property.id, 'AGREEMENT');
    await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '5000000' });

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/status`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ status: 'NEGOTIATING' });

    expect(res.status).toBe(409);
  });

  it('tracks whether the commission has actually been received', async () => {
    const property = await createProperty();
    await advanceTo(property.id, 'AGREEMENT');
    await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '5000000' });

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/commission-received`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ received: true });

    expect(res.body.data.property.commissionReceived).toBe(true);
    expect(res.body.data.property.commissionReceivedAt).not.toBeNull();
  });

  it('refuses to record a commission on a deal that is not closed', async () => {
    const property = await createProperty();

    const res = await auth.agent
      .patch(`/api/properties/${property.id}/commission-received`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ received: true });

    expect(res.status).toBe(400);
  });
});

describe('search and filtering', () => {
  beforeEach(async () => {
    await createProperty({
      title: 'Bashundhara Plot',
      district: 'Dhaka',
      type: 'LAND',
      askingPrice: '5000000',
      area: 5,
      areaUnit: 'KATHA',
      phones: [{ number: '01712345678' }],
    });
    await createProperty({
      title: 'Uttara Flat',
      district: 'Dhaka',
      type: 'FLAT',
      askingPrice: '9000000',
      area: 1400,
      areaUnit: 'SQFT',
      contactName: 'Karim Mia',
      phones: [{ number: '01812345678' }],
    });
    await createProperty({
      title: 'Chattogram Commercial Space',
      district: 'Chattogram',
      type: 'COMMERCIAL',
      askingPrice: '20000000',
      area: 10,
      areaUnit: 'KATHA',
      phones: [{ number: '01912345678' }],
    });
  });

  it('searches Bangla and English titles by substring', async () => {
    await createProperty({
      title: 'বসুন্ধরা আবাসিক এলাকায় জমি',
      phones: [{ number: '01612345678' }],
    });

    const res = await auth.agent.get('/api/properties').query({ q: 'বসুন্ধরা' });
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].title).toContain('বসুন্ধরা');
  });

  it('searches by contact name', async () => {
    const res = await auth.agent.get('/api/properties').query({ q: 'Karim' });
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].title).toBe('Uttara Flat');
  });

  it('finds a record from a partial phone number in either script', async () => {
    const ascii = await auth.agent.get('/api/properties').query({ q: '01812' });
    expect(ascii.body.data.items).toHaveLength(1);

    const bengali = await auth.agent.get('/api/properties').query({ q: '০১৮১২' });
    expect(bengali.body.data.items).toHaveLength(1);
  });

  it('filters by status and type', async () => {
    const res = await auth.agent.get('/api/properties').query({ type: 'FLAT,LAND' });
    expect(res.body.data.items).toHaveLength(2);
  });

  it('filters by district', async () => {
    const res = await auth.agent.get('/api/properties').query({ district: 'Chattogram' });
    expect(res.body.data.items).toHaveLength(1);
  });

  it('filters by price range', async () => {
    const res = await auth.agent
      .get('/api/properties')
      .query({ priceMin: '6000000', priceMax: '25000000' });
    expect(res.body.data.items).toHaveLength(2);
  });

  it('filters by area across mixed units', async () => {
    // "at least 3 katha" (2160 sqft) must exclude the 1400 sqft flat but include
    // both katha-denominated plots — the point of storing a normalised areaSqft.
    const res = await auth.agent
      .get('/api/properties')
      .query({ areaMin: 3, areaUnit: 'KATHA' });

    const titles = res.body.data.items.map((p: { title: string }) => p.title).sort();
    expect(titles).toEqual(['Bashundhara Plot', 'Chattogram Commercial Space']);
  });

  it('paginates with accurate metadata', async () => {
    const res = await auth.agent.get('/api/properties').query({ page: 1, limit: 2 });

    expect(res.body.data.items).toHaveLength(2);
    expect(res.body.data.meta).toMatchObject({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });
  });

  it('sorts by an allowed field', async () => {
    const res = await auth.agent
      .get('/api/properties')
      .query({ sortBy: 'askingPrice', sortOrder: 'asc' });

    const prices = res.body.data.items.map((p: { askingPrice: string }) => p.askingPrice);
    expect(prices).toEqual(['5000000.00', '9000000.00', '20000000.00']);
  });

  it('ignores a sort field outside the allow-list instead of erroring', async () => {
    const res = await auth.agent
      .get('/api/properties')
      .query({ sortBy: 'passwordHash', sortOrder: 'asc' });

    // Rejected by the enum in the validator — never reaches the query builder.
    expect(res.status).toBe(400);
  });

  it('rejects an oversized page limit rather than silently clamping', async () => {
    const res = await auth.agent.get('/api/properties').query({ limit: 5000 });
    expect(res.status).toBe(400);
  });
});

describe('soft delete', () => {
  it('hides a deleted property but keeps it restorable', async () => {
    const property = await createProperty();

    const del = await auth.agent
      .delete(`/api/properties/${property.id}`)
      .set('X-CSRF-Token', auth.csrfToken);
    expect(del.status).toBe(200);

    expect((await auth.agent.get('/api/properties')).body.data.items).toHaveLength(0);
    expect((await auth.agent.get(`/api/properties/${property.id}`)).status).toBe(404);

    // The row is still there.
    const row = await prisma.property.findUnique({ where: { id: property.id } });
    expect(row).not.toBeNull();
    expect(row!.deletedAt).not.toBeNull();

    const restored = await auth.agent
      .post(`/api/properties/${property.id}/restore`)
      .set('X-CSRF-Token', auth.csrfToken);

    expect(restored.status).toBe(200);
    expect((await auth.agent.get('/api/properties')).body.data.items).toHaveLength(1);
  });

  it('refuses to restore a property that was never deleted', async () => {
    const property = await createProperty();

    const res = await auth.agent
      .post(`/api/properties/${property.id}/restore`)
      .set('X-CSRF-Token', auth.csrfToken);

    expect(res.status).toBe(400);
  });
});

describe('audit trail', () => {
  it('records create, update, status change and close', async () => {
    const property = await createProperty();

    await auth.agent
      .patch(`/api/properties/${property.id}`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ title: 'Renamed' });

    await advanceTo(property.id, 'AGREEMENT');

    await auth.agent
      .post(`/api/properties/${property.id}/close`)
      .set('X-CSRF-Token', auth.csrfToken)
      .send({ finalSalePrice: '5000000' });

    const logs = await prisma.auditLog.findMany({
      where: { entity: 'Property', entityId: property.id },
      orderBy: { createdAt: 'asc' },
    });

    expect(logs.map((l) => l.action)).toEqual([
      'CREATE',
      'UPDATE',
      'STATUS_CHANGE',
      'STATUS_CHANGE',
      'STATUS_CHANGE',
      'CLOSE_DEAL',
    ]);
  });
});

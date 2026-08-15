import { AuditAction, type Prisma, PropertyStatus } from '@prisma/client';
import { notDeleted, prisma } from '../config/prisma.js';
import type {
  ChangeStatusInput,
  CloseDealInput,
  CreatePropertyInput,
  ListPropertiesQuery,
  UpdatePropertyInput,
} from '../validators/property.validator.js';
import { PROPERTY_SORT_FIELDS } from '../validators/property.validator.js';
import { toSqft } from '../utils/area.js';
import {
  buildOrderBy,
  containsFilter,
  inFilter,
  rangeFilter,
  toPaginationArgs,
} from '../utils/apiFeatures.js';
import { appError } from '../utils/globalError.js';
import { calculateCommission } from '../utils/money.js';
import { toPhoneSearchTerm } from '../utils/phone.js';
import { parseVideoUrl } from '../utils/video.js';
import { buildDiff, recordAudit } from './audit.service.js';
import type { SessionContextInfo } from './session.service.js';

/**
 * Property business logic. Controllers never touch Prisma; everything that decides
 * *what is allowed* lives here.
 */

// ── the status state machine ─────────────────────────────────────────────────

/**
 * Legal status transitions.
 *
 * Defined once, here, because the frontend stepper and the API must agree about what
 * is possible — two copies of these rules would eventually disagree, and the user
 * would see a button that produces an error.
 *
 * CLOSED_WON is absent from every list on purpose: it is reachable only through
 * `closeDeal`, which requires a final sale price. Without that constraint a deal
 * could be marked sold with no commission recorded, quietly understating earnings.
 */
const ALLOWED_TRANSITIONS: Record<PropertyStatus, readonly PropertyStatus[]> = {
  [PropertyStatus.NEW]: [
    PropertyStatus.CONTACTED,
    PropertyStatus.ON_HOLD,
    PropertyStatus.CLOSED_LOST,
  ],
  [PropertyStatus.CONTACTED]: [
    PropertyStatus.VISIT_SCHEDULED,
    PropertyStatus.NEGOTIATING,
    PropertyStatus.ON_HOLD,
    PropertyStatus.CLOSED_LOST,
  ],
  [PropertyStatus.VISIT_SCHEDULED]: [
    PropertyStatus.NEGOTIATING,
    PropertyStatus.CONTACTED,
    PropertyStatus.ON_HOLD,
    PropertyStatus.CLOSED_LOST,
  ],
  [PropertyStatus.NEGOTIATING]: [
    PropertyStatus.AGREEMENT,
    PropertyStatus.VISIT_SCHEDULED,
    PropertyStatus.ON_HOLD,
    PropertyStatus.CLOSED_LOST,
  ],
  [PropertyStatus.AGREEMENT]: [
    PropertyStatus.NEGOTIATING,
    PropertyStatus.ON_HOLD,
    PropertyStatus.CLOSED_LOST,
  ],
  // A deal can stall at any point and resume where it left off.
  [PropertyStatus.ON_HOLD]: [
    PropertyStatus.CONTACTED,
    PropertyStatus.VISIT_SCHEDULED,
    PropertyStatus.NEGOTIATING,
    PropertyStatus.AGREEMENT,
    PropertyStatus.CLOSED_LOST,
  ],
  // A lost deal can come back — buyers change their minds.
  [PropertyStatus.CLOSED_LOST]: [
    PropertyStatus.NEW,
    PropertyStatus.CONTACTED,
    PropertyStatus.NEGOTIATING,
  ],
  // Terminal. Reopening a completed sale would invalidate recorded commission.
  [PropertyStatus.CLOSED_WON]: [],
};

export function canTransition(from: PropertyStatus, to: PropertyStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function allowedNextStatuses(from: PropertyStatus): readonly PropertyStatus[] {
  return ALLOWED_TRANSITIONS[from];
}

/** Statuses that count as an active, in-flight deal. */
export const ACTIVE_STATUSES = [
  PropertyStatus.NEW,
  PropertyStatus.CONTACTED,
  PropertyStatus.VISIT_SCHEDULED,
  PropertyStatus.NEGOTIATING,
  PropertyStatus.AGREEMENT,
] as const;

// ── shared query shape ───────────────────────────────────────────────────────

const propertyInclude = {
  phones: { orderBy: { sortOrder: 'asc' } },
  videos: { orderBy: { sortOrder: 'asc' } },
} satisfies Prisma.PropertyInclude;

const propertyDetailInclude = {
  phones: { orderBy: { sortOrder: 'asc' } },
  videos: { orderBy: { sortOrder: 'asc' } },
  statusEvents: { orderBy: { createdAt: 'desc' } },
  inquiries: {
    include: {
      buyer: {
        select: {
          id: true,
          name: true,
          status: true,
          // Only the primary number: an inquiry row shows one, and pulling every buyer's
          // full phone list into every property detail response is waste.
          phones: { orderBy: { sortOrder: 'asc' }, take: 1 },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.PropertyInclude;

export type PropertyWithVideos = Prisma.PropertyGetPayload<{
  include: typeof propertyInclude;
}>;
export type PropertyDetail = Prisma.PropertyGetPayload<{
  include: typeof propertyDetailInclude;
}>;

// ── helpers ──────────────────────────────────────────────────────────────────

/** Turns pasted URLs into validated, embeddable video rows. */
function buildVideoRows(videos: { url: string; label?: string | undefined }[]) {
  return videos.map((video, index) => {
    const parsed = parseVideoUrl(video.url);
    return {
      url: parsed.url,
      provider: parsed.provider,
      // Built server-side by the parser — never accepted from the client.
      embedUrl: parsed.embedUrl,
      label: video.label ?? null,
      sortOrder: index,
    };
  });
}

/** Recomputes the normalised area whenever the value or its unit changes. */
function resolveAreaSqft(
  area: number | undefined,
  unit: Parameters<typeof toSqft>[1],
): string | null {
  if (area === undefined) return null;
  const sqft = toSqft(area.toString(), unit);
  return sqft === null ? null : sqft.toFixed(2);
}

async function findOrThrow(id: string): Promise<PropertyDetail> {
  const property = await prisma.property.findFirst({
    where: { id, ...notDeleted },
    include: propertyDetailInclude,
  });
  if (!property) throw appError('PROPERTY_NOT_FOUND');
  return property;
}

// ── reads ────────────────────────────────────────────────────────────────────

export async function listProperties(query: ListPropertiesQuery): Promise<{
  items: PropertyWithVideos[];
  total: number;
}> {
  const where = buildWhere(query);
  const { skip, take } = toPaginationArgs(query);

  // One round-trip for both, so the count always matches the page it describes.
  const [items, total] = await prisma.$transaction([
    prisma.property.findMany({
      where,
      include: propertyInclude,
      orderBy: buildOrderBy(query, PROPERTY_SORT_FIELDS, {
        field: 'createdAt',
        direction: 'desc',
      }),
      skip,
      take,
    }),
    prisma.property.count({ where }),
  ]);

  return { items, total };
}

function buildWhere(query: ListPropertiesQuery): Prisma.PropertyWhereInput {
  const where: Prisma.PropertyWhereInput = { ...notDeleted };

  if (query.q) {
    // The phone term is normalised separately: "01712" and "+8801712..." should both
    // find the same record, and the raw search string matches neither reliably.
    const phoneTerm = toPhoneSearchTerm(query.q);

    where.OR = [
      { title: containsFilter(query.q) },
      { contactName: containsFilter(query.q) },
      { areaName: containsFilter(query.q) },
      // Now a relation: any of a listing's numbers matching is a hit on the listing.
      ...(phoneTerm ? [{ phones: { some: { number: containsFilter(phoneTerm) } } }] : []),
    ];
  }

  const status = inFilter(query.status);
  if (status) where.status = status;

  const type = inFilter(query.type);
  if (type) where.type = type;

  if (query.district) where.district = containsFilter(query.district);
  if (query.division) where.division = containsFilter(query.division);

  const price = rangeFilter(query.priceMin, query.priceMax);
  if (price) where.askingPrice = price;

  // Convert the requested range into sqft so it matches records stored in any unit.
  const areaMinSqft =
    query.areaMin === undefined
      ? undefined
      : (toSqft(query.areaMin.toString(), query.areaUnit)?.toFixed(2) ?? undefined);
  const areaMaxSqft =
    query.areaMax === undefined
      ? undefined
      : (toSqft(query.areaMax.toString(), query.areaUnit)?.toFixed(2) ?? undefined);

  const area = rangeFilter(areaMinSqft, areaMaxSqft);
  if (area) where.areaSqft = area;

  const created = rangeFilter(query.createdFrom, query.createdTo);
  if (created) where.createdAt = created;

  if (query.commissionReceived !== undefined) {
    where.commissionReceived = query.commissionReceived;
  }

  if (query.hasVideo !== undefined) {
    where.videos = query.hasVideo ? { some: {} } : { none: {} };
  }

  if (query.tags && query.tags.length > 0) {
    where.tags = { hasSome: query.tags };
  }

  return where;
}

export async function getProperty(id: string): Promise<PropertyDetail> {
  return findOrThrow(id);
}

// ── writes ───────────────────────────────────────────────────────────────────

export async function createProperty(
  input: CreatePropertyInput,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  const { phones, videos, area, areaUnit, commissionRate, ...rest } = input;

  // Fall back to the configured default so the rate is always concrete on the record.
  // Freezing it at creation means changing the global default later never rewrites
  // the commission on deals already in flight.
  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  const rate = commissionRate ?? settings?.defaultCommissionRate.toFixed(2) ?? '2.00';

  const property = await prisma.$transaction(async (tx) => {
    const created = await tx.property.create({
      data: {
        ...rest,
        areaUnit,
        area: area?.toString() ?? null,
        areaSqft: resolveAreaSqft(area, areaUnit),
        commissionRate: rate,
        phones: { create: phones },
        videos: { create: buildVideoRows(videos) },
      },
      include: propertyDetailInclude,
    });

    // The opening row of the timeline, so every property has a complete history.
    //
    // `note` is deliberately null. It is for text the *user* typed, and storing an
    // English label like "Record created" there put untranslatable server prose into a
    // Bangla interface — the same mistake the error-code contract exists to prevent.
    // The client derives the label from fromStatus/toStatus instead.
    await tx.statusEvent.create({
      data: { propertyId: created.id, toStatus: created.status },
    });

    return created;
  });

  await recordAudit({
    userId,
    action: AuditAction.CREATE,
    entity: 'Property',
    entityId: property.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(property.id);
}

export async function updateProperty(
  id: string,
  input: UpdatePropertyInput,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  const existing = await findOrThrow(id);

  const { phones, videos, area, areaUnit, ...rest } = input;

  // Area and its unit are coupled: changing either invalidates the stored sqft, so
  // recompute from whichever values apply after the update.
  const effectiveUnit = areaUnit ?? existing.areaUnit;
  const effectiveArea = area ?? (existing.area === null ? undefined : Number(existing.area));
  const areaChanged = area !== undefined || areaUnit !== undefined;

  await prisma.$transaction(async (tx) => {
    await tx.property.update({
      where: { id },
      data: {
        ...rest,
        ...(areaUnit !== undefined && { areaUnit }),
        ...(area !== undefined && { area: area.toString() }),
        ...(areaChanged && { areaSqft: resolveAreaSqft(effectiveArea, effectiveUnit) }),
      },
    });

    // Phones, like videos, are replaced wholesale rather than diffed: the list is short
    // and its order is meaningful (index 0 is the primary), so a partial update would
    // have to reconcile ordering anyway.
    if (phones !== undefined) {
      await tx.propertyPhone.deleteMany({ where: { propertyId: id } });
      await tx.propertyPhone.createMany({
        data: phones.map((phone) => ({ ...phone, propertyId: id })),
      });
    }

    if (videos !== undefined) {
      await tx.propertyVideo.deleteMany({ where: { propertyId: id } });
      if (videos.length > 0) {
        await tx.propertyVideo.createMany({
          data: buildVideoRows(videos).map((video) => ({ ...video, propertyId: id })),
        });
      }
    }
  });

  await recordAudit({
    userId,
    action: AuditAction.UPDATE,
    entity: 'Property',
    entityId: id,
    diff: buildDiff(existing as unknown as Record<string, unknown>, rest),
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

export async function changeStatus(
  id: string,
  input: ChangeStatusInput,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  const existing = await findOrThrow(id);

  if (existing.status === input.status) {
    throw appError('PROPERTY_STATUS_UNCHANGED', { status: input.status });
  }

  if (!canTransition(existing.status, input.status)) {
    const allowed = allowedNextStatuses(existing.status);
    throw allowed.length === 0
      ? appError('PROPERTY_STATUS_TERMINAL', { from: existing.status })
      : appError('PROPERTY_STATUS_TRANSITION_INVALID', {
          from: existing.status,
          to: input.status,
          allowed: [...allowed],
        });
  }

  await prisma.$transaction(async (tx) => {
    await tx.property.update({ where: { id }, data: { status: input.status } });
    // Written in the same transaction as the status itself, so the timeline can
    // never disagree with the current state.
    await tx.statusEvent.create({
      data: {
        propertyId: id,
        fromStatus: existing.status,
        toStatus: input.status,
        note: input.note ?? null,
      },
    });
  });

  await recordAudit({
    userId,
    action: AuditAction.STATUS_CHANGE,
    entity: 'Property',
    entityId: id,
    diff: { status: { from: existing.status, to: input.status } },
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

/**
 * Closes a deal: records the final sale price, computes the commission, and moves the
 * property to CLOSED_WON. All in one transaction — a sale price without its
 * commission, or either without the status, would corrupt the earnings figures.
 */
export async function closeDeal(
  id: string,
  input: CloseDealInput,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  const existing = await findOrThrow(id);

  if (existing.status === PropertyStatus.CLOSED_WON) {
    throw appError('PROPERTY_ALREADY_CLOSED');
  }
  if (existing.status === PropertyStatus.CLOSED_LOST) {
    throw appError('PROPERTY_REOPEN_REQUIRED');
  }

  const rate = input.commissionRate ?? existing.commissionRate.toFixed(2);
  // The one calculation the whole application exists to get right. Decimal maths,
  // rounded exactly once, in utils/money.ts.
  const commissionAmount = calculateCommission(input.finalSalePrice, rate).toFixed(2);
  const now = new Date();

  if (input.buyerId) {
    const buyer = await prisma.buyer.findFirst({
      where: { id: input.buyerId, ...notDeleted },
    });
    if (!buyer) throw appError('BUYER_NOT_FOUND');
  }

  await prisma.$transaction(async (tx) => {
    await tx.property.update({
      where: { id },
      data: {
        status: PropertyStatus.CLOSED_WON,
        finalSalePrice: input.finalSalePrice,
        commissionRate: rate,
        commissionAmount,
        closedAt: now,
      },
    });

    await tx.statusEvent.create({
      data: {
        propertyId: id,
        fromStatus: existing.status,
        toStatus: PropertyStatus.CLOSED_WON,
        // Null unless the user wrote something — see the note in createProperty.
        note: input.note ?? null,
      },
    });

    if (input.buyerId) {
      // Mark the winning inquiry, creating it if this buyer was never formally
      // linked to the property.
      await tx.inquiry.upsert({
        where: { propertyId_buyerId: { propertyId: id, buyerId: input.buyerId } },
        update: { status: 'WON' },
        create: { propertyId: id, buyerId: input.buyerId, status: 'WON' },
      });
      await tx.buyer.update({ where: { id: input.buyerId }, data: { status: 'CLOSED' } });
    }
  });

  await recordAudit({
    userId,
    action: AuditAction.CLOSE_DEAL,
    entity: 'Property',
    entityId: id,
    diff: {
      status: { from: existing.status, to: PropertyStatus.CLOSED_WON },
      finalSalePrice: { from: null, to: input.finalSalePrice },
      commissionAmount: { from: null, to: commissionAmount },
    },
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

export async function setCommissionReceived(
  id: string,
  received: boolean,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  const existing = await findOrThrow(id);

  if (existing.status !== PropertyStatus.CLOSED_WON) {
    throw appError('PROPERTY_COMMISSION_REQUIRES_CLOSE');
  }

  await prisma.property.update({
    where: { id },
    data: {
      commissionReceived: received,
      commissionReceivedAt: received ? new Date() : null,
    },
  });

  await recordAudit({
    userId,
    action: AuditAction.COMMISSION_RECEIVED,
    entity: 'Property',
    entityId: id,
    diff: { commissionReceived: { from: existing.commissionReceived, to: received } },
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

/** Soft delete. The row stays, so a misclick is recoverable and history survives. */
export async function deleteProperty(
  id: string,
  userId: string,
  context: SessionContextInfo,
): Promise<void> {
  await findOrThrow(id);

  await prisma.property.update({ where: { id }, data: { deletedAt: new Date() } });

  await recordAudit({
    userId,
    action: AuditAction.DELETE,
    entity: 'Property',
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
  });
}

export async function restoreProperty(
  id: string,
  userId: string,
  context: SessionContextInfo,
): Promise<PropertyDetail> {
  // Deliberately not filtered by notDeleted — this is the one path that needs to see
  // deleted rows.
  const existing = await prisma.property.findUnique({ where: { id } });
  if (!existing) throw appError('PROPERTY_NOT_FOUND');
  if (existing.deletedAt === null) throw appError('PROPERTY_NOT_DELETED');

  await prisma.property.update({ where: { id }, data: { deletedAt: null } });

  await recordAudit({
    userId,
    action: AuditAction.RESTORE,
    entity: 'Property',
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

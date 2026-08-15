import { AuditAction, type Prisma, PropertyStatus } from '@prisma/client';
import { notDeleted, prisma } from '../config/prisma.js';
import {
  buildOrderBy,
  containsFilter,
  inFilter,
  rangeFilter,
  toPaginationArgs,
} from '../utils/apiFeatures.js';
import { appError } from '../utils/globalError.js';
import { toDecimal } from '../utils/money.js';
import { toPhoneSearchTerm } from '../utils/phone.js';
import { BUYER_SORT_FIELDS } from '../validators/buyer.validator.js';
import type {
  CreateBuyerInput,
  ListBuyersQuery,
  UpdateBuyerInput,
} from '../validators/buyer.validator.js';
import { buildDiff, recordAudit } from './audit.service.js';
import type { SessionContextInfo } from './session.service.js';

/**
 * Buyers, and the matching that connects them to properties.
 *
 * The Buyer table is what turns this from a list of listings into a referral
 * business: one buyer is shown many properties, one property is shown to many
 * buyers, and the Inquiry join records who saw what.
 */

const buyerInclude = {
  phones: { orderBy: { sortOrder: 'asc' } },
  inquiries: {
    include: {
      property: {
        select: { id: true, title: true, type: true, status: true, askingPrice: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.BuyerInclude;

export type BuyerWithInquiries = Prisma.BuyerGetPayload<{ include: typeof buyerInclude }>;

async function findOrThrow(id: string): Promise<BuyerWithInquiries> {
  const buyer = await prisma.buyer.findFirst({
    where: { id, ...notDeleted },
    include: buyerInclude,
  });
  if (!buyer) throw appError('BUYER_NOT_FOUND');
  return buyer;
}

// ── reads ────────────────────────────────────────────────────────────────────

export async function listBuyers(query: ListBuyersQuery): Promise<{
  items: BuyerWithInquiries[];
  total: number;
}> {
  const where: Prisma.BuyerWhereInput = { ...notDeleted };

  if (query.q) {
    const phoneTerm = toPhoneSearchTerm(query.q);
    where.OR = [
      { name: containsFilter(query.q) },
      // Now a relation: any of a buyer's numbers matching is a hit on the buyer.
      ...(phoneTerm ? [{ phones: { some: { number: containsFilter(phoneTerm) } } }] : []),
    ];
  }

  const status = inFilter(query.status);
  if (status) where.status = status;

  if (query.preferredType && query.preferredType.length > 0) {
    where.preferredTypes = { hasSome: query.preferredType };
  }

  // Filters the buyer's own budget ceiling, e.g. "buyers who can spend 50 lakh+".
  const budget = rangeFilter(query.budgetMin, query.budgetMax);
  if (budget) where.budgetMax = budget;

  const { skip, take } = toPaginationArgs(query);

  const [items, total] = await prisma.$transaction([
    prisma.buyer.findMany({
      where,
      include: buyerInclude,
      orderBy: buildOrderBy(query, BUYER_SORT_FIELDS, {
        field: 'createdAt',
        direction: 'desc',
      }),
      skip,
      take,
    }),
    prisma.buyer.count({ where }),
  ]);

  return { items, total };
}

export async function getBuyer(id: string): Promise<BuyerWithInquiries> {
  return findOrThrow(id);
}

// ── writes ───────────────────────────────────────────────────────────────────

export async function createBuyer(
  input: CreateBuyerInput,
  userId: string,
  context: SessionContextInfo,
): Promise<BuyerWithInquiries> {
  const { phones, ...rest } = input;
  const buyer = await prisma.buyer.create({
    data: { ...rest, phones: { create: phones } },
  });

  await recordAudit({
    userId,
    action: AuditAction.CREATE,
    entity: 'Buyer',
    entityId: buyer.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(buyer.id);
}

export async function updateBuyer(
  id: string,
  input: UpdateBuyerInput,
  userId: string,
  context: SessionContextInfo,
): Promise<BuyerWithInquiries> {
  const existing = await findOrThrow(id);
  const { phones, ...rest } = input;

  // Replaced wholesale rather than diffed, for the same reason as a property's phones:
  // the list is short and its order is meaningful.
  await prisma.$transaction(async (tx) => {
    await tx.buyer.update({ where: { id }, data: rest });

    if (phones !== undefined) {
      await tx.buyerPhone.deleteMany({ where: { buyerId: id } });
      await tx.buyerPhone.createMany({
        data: phones.map((phone) => ({ ...phone, buyerId: id })),
      });
    }
  });

  await recordAudit({
    userId,
    action: AuditAction.UPDATE,
    entity: 'Buyer',
    entityId: id,
    diff: buildDiff(existing as unknown as Record<string, unknown>, rest),
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

export async function deleteBuyer(
  id: string,
  userId: string,
  context: SessionContextInfo,
): Promise<void> {
  await findOrThrow(id);
  await prisma.buyer.update({ where: { id }, data: { deletedAt: new Date() } });

  await recordAudit({
    userId,
    action: AuditAction.DELETE,
    entity: 'Buyer',
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
  });
}

export async function restoreBuyer(
  id: string,
  userId: string,
  context: SessionContextInfo,
): Promise<BuyerWithInquiries> {
  const existing = await prisma.buyer.findUnique({ where: { id } });
  if (!existing) throw appError('BUYER_NOT_FOUND');
  // 400, not 404: the record exists, the request is just wrong about its state.
  // Matches restoreProperty.
  if (existing.deletedAt === null) throw appError('BUYER_NOT_DELETED');

  await prisma.buyer.update({ where: { id }, data: { deletedAt: null } });

  await recordAudit({
    userId,
    action: AuditAction.RESTORE,
    entity: 'Buyer',
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return findOrThrow(id);
}

// ── matching ─────────────────────────────────────────────────────────────────

/**
 * Properties over budget by more than this are not shown at all. A little headroom is
 * deliberate: a buyer with a 50 lakh ceiling will usually still look at 52 lakh, and
 * filtering those out hides genuinely useful matches.
 */
const BUDGET_TOLERANCE = 0.1;

/** Ceiling on rows scored in Node. Comfortably above a one-person portfolio; exists so
 *  the endpoint cannot degrade if the data ever grows unexpectedly. */
const MATCH_CANDIDATE_LIMIT = 300;

/**
 * Why a property was suggested.
 *
 * A structured code plus its value, not a prose string. The client renders it in the
 * user's language — the same reasoning as the error-code contract: this text is
 * user-facing, Bangla is the default language, and an English "preferred area
 * (bashundhara)" sitting inside an otherwise-Bangla card is exactly the sort of leak
 * that goes unnoticed for months.
 */
export type MatchReason =
  | { code: 'WITHIN_BUDGET' }
  | { code: 'NEAR_BUDGET' }
  | { code: 'PREFERRED_TYPE'; value: string }
  | { code: 'PREFERRED_AREA'; value: string };

export interface PropertyMatch {
  property: Prisma.PropertyGetPayload<{ include: { phones: true; videos: true } }>;
  score: number;
  reasons: MatchReason[];
}

/**
 * Suggests properties for a buyer.
 *
 * Hard constraints run in SQL: the property must be live, not already shown to this
 * buyer, and within budget plus tolerance. Soft scoring — type and area preference —
 * runs in Node, because `preferredAreas` is free text matched against two different
 * columns, and expressing that in SQL would need raw queries for no practical gain at
 * this data volume.
 */
export async function findMatches(buyerId: string): Promise<PropertyMatch[]> {
  const buyer = await findOrThrow(buyerId);

  const budgetMin = toDecimal(buyer.budgetMin);
  const budgetMax = toDecimal(buyer.budgetMax);

  const where: Prisma.PropertyWhereInput = {
    ...notDeleted,
    // A closed deal is not a suggestion.
    status: { notIn: [PropertyStatus.CLOSED_WON, PropertyStatus.CLOSED_LOST] },
    // Never re-suggest something this buyer has already been shown.
    inquiries: { none: { buyerId } },
  };

  if (budgetMax) {
    where.askingPrice = {
      lte: budgetMax.times(1 + BUDGET_TOLERANCE).toFixed(2),
      ...(budgetMin && { gte: budgetMin.times(1 - BUDGET_TOLERANCE).toFixed(2) }),
    };
  } else if (budgetMin) {
    where.askingPrice = { gte: budgetMin.times(1 - BUDGET_TOLERANCE).toFixed(2) };
  }

  const candidates = await prisma.property.findMany({
    where,
    include: { phones: { orderBy: { sortOrder: 'asc' } }, videos: true },
    orderBy: { createdAt: 'desc' },
    take: MATCH_CANDIDATE_LIMIT,
  });

  // Lowercased for comparison, but the *original* is what gets reported back — the
  // user typed "Bashundhara" and should not be shown "bashundhara" in the reason chip.
  const preferredAreas = buyer.preferredAreas.map((area) => ({
    original: area,
    lower: area.toLowerCase(),
  }));

  const matches = candidates.map((property): PropertyMatch => {
    let score = 0;
    const reasons: MatchReason[] = [];

    // ── budget ──
    const price = toDecimal(property.askingPrice);
    if (price) {
      const withinExact =
        (!budgetMin || price.greaterThanOrEqualTo(budgetMin)) &&
        (!budgetMax || price.lessThanOrEqualTo(budgetMax));

      if (withinExact) {
        score += 40;
        reasons.push({ code: 'WITHIN_BUDGET' });
      } else {
        // Only reachable inside the tolerance band, since anything further out was
        // excluded by the SQL filter above.
        score += 15;
        reasons.push({ code: 'NEAR_BUDGET' });
      }
    }

    // ── property type ──
    if (buyer.preferredTypes.length === 0) {
      // No stated preference is not a mismatch; give partial credit so these records
      // still rank above ones that actively conflict.
      score += 15;
    } else if (buyer.preferredTypes.includes(property.type)) {
      score += 30;
      reasons.push({ code: 'PREFERRED_TYPE', value: property.type });
    }

    // ── location ──
    if (preferredAreas.length > 0) {
      const haystack = [property.areaName, property.district, property.upazila]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.toLowerCase());

      const matchedArea = preferredAreas.find((area) =>
        haystack.some((value) => value.includes(area.lower) || area.lower.includes(value)),
      );

      if (matchedArea) {
        score += 30;
        reasons.push({ code: 'PREFERRED_AREA', value: matchedArea.original });
      }
    } else {
      score += 15;
    }

    return { property, score, reasons };
  });

  return (
    matches
      // A record matching nothing at all is noise, not a suggestion.
      .filter((match) => match.score > 0)
      .sort((a, b) =>
        b.score === a.score
          ? b.property.createdAt.getTime() - a.property.createdAt.getTime()
          : b.score - a.score,
      )
  );
}

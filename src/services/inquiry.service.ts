import { AuditAction, BuyerStatus } from '@prisma/client';
import { notDeleted, prisma } from '../config/prisma.js';
import { appError } from '../utils/globalError.js';
import type { CreateInquiryInput, UpdateInquiryInput } from '../validators/buyer.validator.js';
import { buildDiff, recordAudit } from './audit.service.js';
import type { SessionContextInfo } from './session.service.js';

/**
 * Inquiries — the record that a given buyer was shown a given property.
 *
 * The (property, buyer) pair is unique in the schema, so the same pairing cannot be
 * recorded twice. That constraint is surfaced here as a readable 409 rather than
 * being left to Prisma's P2002, which would produce a message about a database index.
 */

const inquiryInclude = {
  property: {
    select: { id: true, title: true, type: true, status: true, askingPrice: true },
  },
  buyer: {
    select: {
      id: true,
      name: true,
      status: true,
      // Primary number only — an inquiry row shows one.
      phones: { orderBy: { sortOrder: 'asc' }, take: 1 },
    },
  },
} as const;

export async function createInquiry(
  input: CreateInquiryInput,
  userId: string,
  context: SessionContextInfo,
) {
  // Check both sides exist and are not soft-deleted before writing, so a bad id
  // produces "Property not found" rather than a foreign-key error.
  const [property, buyer] = await Promise.all([
    prisma.property.findFirst({ where: { id: input.propertyId, ...notDeleted } }),
    prisma.buyer.findFirst({ where: { id: input.buyerId, ...notDeleted } }),
  ]);

  if (!property) throw appError('PROPERTY_NOT_FOUND');
  if (!buyer) throw appError('BUYER_NOT_FOUND');

  const existing = await prisma.inquiry.findUnique({
    where: { propertyId_buyerId: { propertyId: input.propertyId, buyerId: input.buyerId } },
  });

  if (existing) {
    throw appError('INQUIRY_DUPLICATE', { buyerName: buyer.name });
  }

  const inquiry = await prisma.$transaction(async (tx) => {
    // The buyer promotion runs *before* the inquiry is created, not after: the
    // create's `include` reads the buyer row, so promoting afterwards would return a
    // response still showing ACTIVE even though the database was correct.
    //
    // A buyer with at least one inquiry is no longer merely "active" — they are being
    // matched. Keeps the buyer list meaningful without manual upkeep.
    if (buyer.status === BuyerStatus.ACTIVE) {
      await tx.buyer.update({
        where: { id: buyer.id },
        data: { status: BuyerStatus.MATCHED },
      });
    }

    return tx.inquiry.create({ data: input, include: inquiryInclude });
  });

  await recordAudit({
    userId,
    action: AuditAction.CREATE,
    entity: 'Inquiry',
    entityId: inquiry.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return inquiry;
}

export async function updateInquiry(
  id: string,
  input: UpdateInquiryInput,
  userId: string,
  context: SessionContextInfo,
) {
  const existing = await prisma.inquiry.findUnique({ where: { id } });
  if (!existing) throw appError('INQUIRY_NOT_FOUND');

  const updated = await prisma.inquiry.update({
    where: { id },
    data: input,
    include: inquiryInclude,
  });

  await recordAudit({
    userId,
    action: AuditAction.UPDATE,
    entity: 'Inquiry',
    entityId: id,
    diff: buildDiff(existing as unknown as Record<string, unknown>, input),
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return updated;
}

/**
 * Hard delete, unlike properties and buyers.
 *
 * An inquiry is a link rather than a record of substance — removing a wrongly-created
 * one should leave no trace, and the audit log already records that it existed. Soft
 * deleting would also break the unique (property, buyer) constraint, since the pair
 * could never be re-created.
 */
export async function deleteInquiry(
  id: string,
  userId: string,
  context: SessionContextInfo,
): Promise<void> {
  const existing = await prisma.inquiry.findUnique({ where: { id } });
  if (!existing) throw appError('INQUIRY_NOT_FOUND');

  await prisma.inquiry.delete({ where: { id } });

  await recordAudit({
    userId,
    action: AuditAction.DELETE,
    entity: 'Inquiry',
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
  });
}

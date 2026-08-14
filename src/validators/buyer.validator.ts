import { BuyerStatus, InquiryStatus, PropertyType } from '@prisma/client';
import { z } from 'zod';
import {
  enumArrayQuery,
  moneyField,
  optionalPhone,
  optionalText,
  paginationQuery,
  requiredPhone,
  searchQuery,
  shortText,
} from './common.validator.js';

export const BUYER_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'status'] as const;

const baseBuyer = {
  name: shortText('Name', 120),
  phone: requiredPhone('Phone'),
  altPhone: optionalPhone('Alternate phone'),

  budgetMin: moneyField('Minimum budget').optional(),
  budgetMax: moneyField('Maximum budget').optional(),

  preferredTypes: z.array(z.nativeEnum(PropertyType)).max(5).default([]),
  /** Free text — a buyer thinks in neighbourhood names, not administrative divisions. */
  preferredAreas: z.array(z.string().trim().min(1).max(80)).max(10).default([]),

  status: z.nativeEnum(BuyerStatus).default(BuyerStatus.ACTIVE),
  notes: optionalText(5000),
};

/** A minimum above the maximum is a transposition, and it would silently match nothing. */
const budgetOrderCheck = <T extends { budgetMin?: string; budgetMax?: string }>(
  data: T,
  ctx: z.RefinementCtx,
): void => {
  if (data.budgetMin === undefined || data.budgetMax === undefined) return;
  if (Number(data.budgetMin) > Number(data.budgetMax)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['budgetMax'],
      message: 'Maximum budget cannot be lower than the minimum',
    });
  }
};

export const createBuyerSchema = z.object(baseBuyer).superRefine(budgetOrderCheck);

export const updateBuyerSchema = z
  .object({
    ...baseBuyer,
    preferredTypes: z.array(z.nativeEnum(PropertyType)).max(5).optional(),
    preferredAreas: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    status: z.nativeEnum(BuyerStatus).optional(),
  })
  .partial()
  .superRefine(budgetOrderCheck)
  .refine((data) => Object.keys(data).length > 0, 'No fields to update');

export const listBuyersSchema = z.object({
  ...paginationQuery,
  q: searchQuery,
  status: enumArrayQuery(Object.values(BuyerStatus) as [BuyerStatus, ...BuyerStatus[]]),
  preferredType: enumArrayQuery(
    Object.values(PropertyType) as [PropertyType, ...PropertyType[]],
  ),
  budgetMin: moneyField('Minimum budget').optional(),
  budgetMax: moneyField('Maximum budget').optional(),
  sortBy: z.enum(BUYER_SORT_FIELDS).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

// ── inquiries ────────────────────────────────────────────────────────────────

export const createInquirySchema = z.object({
  propertyId: z.string().uuid('Invalid property id'),
  buyerId: z.string().uuid('Invalid buyer id'),
  status: z.nativeEnum(InquiryStatus).default(InquiryStatus.INTERESTED),
  offeredPrice: moneyField('Offered price').optional(),
  visitedAt: z.coerce.date().optional(),
  notes: optionalText(2000),
});

/**
 * WON is absent on purpose, mirroring the property status rule: an inquiry becomes
 * WON only as part of closing the deal, so the commission is always recorded
 * alongside it.
 */
export const updateInquirySchema = z
  .object({
    status: z
      .nativeEnum(InquiryStatus)
      .refine(
        (value) => value !== InquiryStatus.WON,
        'An inquiry is marked won by closing the deal on the property',
      ),
    offeredPrice: moneyField('Offered price'),
    visitedAt: z.coerce.date(),
    notes: optionalText(2000),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, 'No fields to update');

export type CreateBuyerInput = z.infer<typeof createBuyerSchema>;
export type UpdateBuyerInput = z.infer<typeof updateBuyerSchema>;
export type ListBuyersQuery = z.infer<typeof listBuyersSchema>;
export type CreateInquiryInput = z.infer<typeof createInquirySchema>;
export type UpdateInquiryInput = z.infer<typeof updateInquirySchema>;

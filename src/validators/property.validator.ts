import {
  AreaUnit,
  Facing,
  PropertyStatus,
  PropertyType,
  SourcePlatform,
} from '@prisma/client';
import { z } from 'zod';
import {
  commissionRateField,
  dateQuery,
  enumArrayQuery,
  moneyField,
  numberField,
  optionalPhone,
  optionalText,
  paginationQuery,
  requiredPhone,
  searchQuery,
  shortText,
  stringArrayQuery,
} from './common.validator.js';

/** Sortable columns. This list is a security boundary — see utils/apiFeatures.ts. */
export const PROPERTY_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'title',
  'askingPrice',
  'areaSqft',
  'status',
  'closedAt',
] as const;

/**
 * A video link as pasted by the user.
 *
 * Only the URL is accepted. `provider` and `embedUrl` are derived server-side by
 * utils/video.ts and are never taken from the client — `embedUrl` ends up in an
 * iframe src, so accepting one would hand an attacker the frame.
 */
const videoInput = z.object({
  url: z.string().trim().min(1, 'Video link is required').max(2000, 'Video link is too long'),
  label: z.string().trim().max(100).optional(),
});

const baseProperty = {
  // ── the four required fields ──
  title: shortText('Title', 200),
  contactName: shortText('Contact name', 120),
  contactPhone: requiredPhone('Contact phone'),
  videos: z.array(videoInput).max(10, 'At most 10 videos per property').default([]),

  altPhone: optionalPhone('Alternate phone'),
  type: z.nativeEnum(PropertyType),

  askingPrice: moneyField('Asking price').optional(),
  negotiatedPrice: moneyField('Negotiated price').optional(),
  commissionRate: commissionRateField.optional(),

  area: numberField('Area', { min: 0, max: 1_000_000 }).optional(),
  areaUnit: z.nativeEnum(AreaUnit).default(AreaUnit.KATHA),

  division: z.string().trim().max(60).optional(),
  district: z.string().trim().max(60).optional(),
  upazila: z.string().trim().max(60).optional(),
  areaName: z.string().trim().max(120).optional(),
  addressLine: z.string().trim().max(300).optional(),
  landmark: z.string().trim().max(200).optional(),

  bedrooms: numberField('Bedrooms', { min: 0, max: 50, integer: true }).optional(),
  bathrooms: numberField('Bathrooms', { min: 0, max: 50, integer: true }).optional(),
  floorNo: numberField('Floor', { min: -5, max: 200, integer: true }).optional(),
  totalFloors: numberField('Total floors', { min: 0, max: 200, integer: true }).optional(),
  facing: z.nativeEnum(Facing).optional(),
  isReadyToMove: z.coerce.boolean().default(false),

  sourceUrl: z.string().trim().url('Source link must be a valid URL').max(2000).optional(),
  sourcePlatform: z.nativeEnum(SourcePlatform).default(SourcePlatform.FACEBOOK),

  notes: optionalText(5000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20, 'At most 20 tags').default([]),
};

/**
 * A negotiated price above the asking price is almost always a typo — two fields
 * transposed. Catching it here costs nothing and prevents a wrong commission later.
 */
const priceOrderCheck = <T extends { askingPrice?: string; negotiatedPrice?: string }>(
  data: T,
  ctx: z.RefinementCtx,
): void => {
  if (data.askingPrice === undefined || data.negotiatedPrice === undefined) return;
  if (Number(data.negotiatedPrice) > Number(data.askingPrice)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['negotiatedPrice'],
      message: 'Negotiated price cannot be higher than the asking price',
    });
  }
};

export const createPropertySchema = z.object(baseProperty).superRefine(priceOrderCheck);

/**
 * Update is a partial of create, minus the defaults — `.partial()` on a schema with
 * `.default()` would otherwise re-apply those defaults on every PATCH, silently
 * resetting fields the caller never mentioned.
 */
export const updatePropertySchema = z
  .object({
    ...baseProperty,
    videos: z.array(videoInput).max(10).optional(),
    areaUnit: z.nativeEnum(AreaUnit).optional(),
    isReadyToMove: z.coerce.boolean().optional(),
    sourcePlatform: z.nativeEnum(SourcePlatform).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  })
  .partial()
  .superRefine(priceOrderCheck)
  .refine((data) => Object.keys(data).length > 0, 'No fields to update');

/**
 * Status changes go through here, except CLOSED_WON.
 *
 * Closing a deal requires a final sale price in order to compute the commission, so
 * it has its own endpoint. Allowing it here would let a deal be marked won with a
 * null commission — a silently wrong number on the earnings dashboard.
 */
export const changeStatusSchema = z.object({
  status: z
    .nativeEnum(PropertyStatus)
    .refine(
      (value) => value !== PropertyStatus.CLOSED_WON,
      'Use the close-deal endpoint to mark a property as sold, so the commission can be calculated',
    ),
  note: z.string().trim().max(500).optional(),
});

export const closeDealSchema = z.object({
  finalSalePrice: moneyField('Final sale price'),
  // Frozen onto the record at close. Omitted means keep whatever the record carries.
  commissionRate: commissionRateField.optional(),
  buyerId: z.string().uuid('Invalid buyer id').optional(),
  note: z.string().trim().max(500).optional(),
});

export const commissionReceivedSchema = z.object({
  received: z.boolean(),
});

export const listPropertiesSchema = z.object({
  ...paginationQuery,
  q: searchQuery,

  status: enumArrayQuery(
    Object.values(PropertyStatus) as [PropertyStatus, ...PropertyStatus[]],
  ),
  type: enumArrayQuery(Object.values(PropertyType) as [PropertyType, ...PropertyType[]]),

  district: z.string().trim().max(60).optional(),
  division: z.string().trim().max(60).optional(),

  priceMin: moneyField('Minimum price').optional(),
  priceMax: moneyField('Maximum price').optional(),

  // Range is given in a unit and converted to sqft server-side, so a filter written
  // in katha still matches records entered in decimal or square feet.
  areaMin: numberField('Minimum area', { min: 0 }).optional(),
  areaMax: numberField('Maximum area', { min: 0 }).optional(),
  areaUnit: z.nativeEnum(AreaUnit).default(AreaUnit.KATHA),

  createdFrom: dateQuery,
  createdTo: dateQuery,

  commissionReceived: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasVideo: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  tags: stringArrayQuery,

  sortBy: z.enum(PROPERTY_SORT_FIELDS).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

export type CreatePropertyInput = z.infer<typeof createPropertySchema>;
export type UpdatePropertyInput = z.infer<typeof updatePropertySchema>;
export type ChangeStatusInput = z.infer<typeof changeStatusSchema>;
export type CloseDealInput = z.infer<typeof closeDealSchema>;
export type ListPropertiesQuery = z.infer<typeof listPropertiesSchema>;

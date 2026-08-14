import { z } from 'zod';
import { commissionRateField } from './common.validator.js';

/**
 * Changing the default rate affects only properties created afterwards — each record
 * freezes its own rate at creation, so deals already in flight keep the terms they
 * were entered with.
 */
export const updateSettingsSchema = z
  .object({
    defaultCommissionRate: commissionRateField,
    // Taka only for now. The field exists so the schema does not need migrating if
    // that ever changes, but an unsupported value is rejected rather than stored.
    currency: z.literal('BDT'),
    locale: z.enum(['en', 'bn']),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, 'No settings to update');

export const dashboardQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).default(12),
});

export const attentionQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;
export type AttentionQuery = z.infer<typeof attentionQuerySchema>;

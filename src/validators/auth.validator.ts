import { z } from 'zod';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../utils/password.js';

/**
 * Auth request schemas.
 *
 * Note the asymmetry on password length: login accepts any length up to the maximum
 * and lets the hash comparison fail, while password *change* enforces the minimum.
 * Rejecting a short password at login with "too short" would confirm that no account
 * uses it — a small leak, but free to avoid.
 */

const email = z
  .string()
  .trim()
  .min(1, 'Email is required')
  .max(255, 'Email is too long')
  .email('Enter a valid email address')
  .toLowerCase();

export const loginSchema = z.object({
  email,
  password: z
    .string()
    .min(1, 'Password is required')
    .max(PASSWORD_MAX_LENGTH, 'Password is too long'),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
      .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`),
    confirmPassword: z.string().min(1, 'Please confirm the new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from the current one',
    path: ['newPassword'],
  });

export const updateLocaleSchema = z.object({
  locale: z.enum(['en', 'bn'], {
    errorMap: () => ({ message: 'Language must be either English or Bangla' }),
  }),
});

export const sessionIdParamSchema = z.object({
  id: z.string().uuid('Invalid session id'),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type UpdateLocaleInput = z.infer<typeof updateLocaleSchema>;

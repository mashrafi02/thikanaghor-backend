import { AuditAction } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { recordAudit } from './audit.service.js';
import type { SessionContextInfo } from './session.service.js';
import type { UpdateSettingsInput } from '../validators/settings.validator.js';

/**
 * Application settings — a single row, always id = 1.
 *
 * `upsert` rather than `findUnique` so a fresh database that has not been seeded
 * still serves defaults instead of 500-ing. The singleton is enforced here rather
 * than by a database constraint, because "exactly one row" is awkward to express in
 * SQL and this is the only code path that writes it.
 */

const SINGLETON_ID = 1;

const DEFAULTS = {
  defaultCommissionRate: '2.00',
  currency: 'BDT',
  locale: 'bn',
} as const;

export async function getSettings() {
  return prisma.settings.upsert({
    where: { id: SINGLETON_ID },
    update: {},
    create: { id: SINGLETON_ID, ...DEFAULTS },
  });
}

export async function updateSettings(
  input: UpdateSettingsInput,
  userId: string,
  context: SessionContextInfo,
) {
  const existing = await getSettings();

  const updated = await prisma.settings.update({
    where: { id: SINGLETON_ID },
    data: input,
  });

  await recordAudit({
    userId,
    action: AuditAction.SETTINGS_UPDATE,
    entity: 'Settings',
    entityId: undefined,
    diff: {
      ...(input.defaultCommissionRate !== undefined && {
        defaultCommissionRate: {
          from: existing.defaultCommissionRate.toFixed(2),
          to: updated.defaultCommissionRate.toFixed(2),
        },
      }),
      ...(input.currency !== undefined && {
        currency: { from: existing.currency, to: updated.currency },
      }),
      ...(input.locale !== undefined && {
        locale: { from: existing.locale, to: updated.locale },
      }),
    },
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return updated;
}

export function serializeSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  return {
    defaultCommissionRate: settings.defaultCommissionRate.toFixed(2),
    currency: settings.currency,
    locale: settings.locale,
    updatedAt: settings.updatedAt,
  };
}

import type { AuditAction, Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { logger } from '../utils/logger.js';

/**
 * Audit trail.
 *
 * Records who changed what, when. Two design rules:
 *
 *  1. **Never break the request.** Audit writes are wrapped and logged on failure but
 *     never rethrown. Losing an audit row is bad; failing a user's property update
 *     because the audit insert hit a constraint is worse.
 *  2. **Never record a secret.** Password hashes and session tokens are stripped
 *     before the diff is stored, so the audit table can be read freely during support
 *     without exposing credentials.
 */

/** Fields that must never appear in a stored diff, whatever the caller passes. */
const SENSITIVE_FIELDS = new Set([
  'password',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'token',
  'tokenHash',
  'csrfToken',
]);

export interface FieldChange {
  from: unknown;
  to: unknown;
}

export interface AuditContext {
  userId?: string | undefined;
  action: AuditAction;
  entity: string;
  entityId?: string | undefined;
  diff?: Record<string, FieldChange> | undefined;
  ip?: string | undefined;
  userAgent?: string | undefined;
}

function stripSensitive(diff: Record<string, FieldChange>): Record<string, FieldChange> {
  const safe: Record<string, FieldChange> = {};

  for (const [field, change] of Object.entries(diff)) {
    if (SENSITIVE_FIELDS.has(field)) {
      // Record that it changed without recording what it changed to.
      safe[field] = { from: '[redacted]', to: '[redacted]' };
      continue;
    }
    safe[field] = change;
  }

  return safe;
}

/**
 * Computes the changed fields between two versions of a record.
 *
 * Only fields that actually differ are included, so an update that touches one field
 * produces a one-field diff rather than a full row copy. Dates and Decimals are
 * compared by their string form — otherwise two equal values would register as a
 * change because they are different object instances.
 */
export function buildDiff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
): Record<string, FieldChange> {
  const diff: Record<string, FieldChange> = {};

  for (const [field, nextValue] of Object.entries(after)) {
    const previousValue = before[field];
    if (normalize(previousValue) === normalize(nextValue)) continue;
    diff[field] = { from: serializeValue(previousValue), to: serializeValue(nextValue) };
  }

  return diff;
}

/**
 * Prisma returns NUMERIC columns as Decimal objects. They compare by identity rather
 * than value, so without this two equal amounts would register as a change on every
 * single update.
 */
interface DecimalLike {
  toFixed: (decimalPlaces?: number) => string;
}

function isDecimalLike(value: unknown): value is DecimalLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toFixed' in value &&
    typeof value.toFixed === 'function'
  );
}

/** Sentinel for absent values. Distinct from any real string, so null and undefined
 *  compare equal to each other but never to the literal text "null". */
const NULLISH = '\u0000__nullish__';

function normalize(value: unknown): string {
  if (value === null || value === undefined) return NULLISH;
  if (value instanceof Date) return value.toISOString();
  if (isDecimalLike(value)) return value.toFixed();
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? NULLISH;
}

function serializeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (isDecimalLike(value)) return value.toFixed();
  // Everything else is already JSON-serialisable and is stored as-is.
  return value;
}

/**
 * Writes an audit entry. Fire-and-forget from the caller's perspective — awaiting it
 * is optional and failures are swallowed.
 */
export async function recordAudit(context: AuditContext): Promise<void> {
  try {
    const diff = context.diff ? stripSensitive(context.diff) : undefined;

    // An update where nothing actually changed is not worth a row.
    if (diff && Object.keys(diff).length === 0) return;

    await prisma.auditLog.create({
      data: {
        userId: context.userId ?? null,
        action: context.action,
        entity: context.entity,
        entityId: context.entityId ?? null,
        diff: (diff ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: context.ip ?? null,
        userAgent: context.userAgent?.slice(0, 500) ?? null,
      },
    });
  } catch (error) {
    logger.error(
      { err: error, action: context.action, entity: context.entity },
      'Failed to write audit log',
    );
  }
}

import { createHash, randomBytes } from 'node:crypto';
import type { Session, User } from '@prisma/client';
import { sessionAbsoluteTtlMs, sessionTtlMs } from '../config/cookie.js';
import { SESSION_TOKEN_BYTES, SESSION_TOUCH_INTERVAL_MS } from '../config/constants.js';
import { prisma } from '../config/prisma.js';
import type { AuthUser } from '../types/express.js';

/**
 * Opaque server-side sessions.
 *
 * The cookie carries a random 256-bit token; the database stores only its SHA-256
 * hash. A leaked database dump therefore contains no usable sessions — the same
 * reasoning as password hashing, minus the need for a slow KDF (the token is
 * high-entropy and unguessable, so there is nothing to brute-force).
 *
 * Chosen over JWT deliberately. For one user the only property JWTs offer is
 * stateless verification, which is worthless here, while the cost — a token that
 * stays valid until it expires, with no way to revoke it on logout — is real.
 */

export interface SessionContextInfo {
  userAgent?: string | undefined;
  ip?: string | undefined;
}

export interface ValidatedSession {
  user: AuthUser;
  session: Session;
}

/**
 * SHA-256, not a password hash. The token has 256 bits of entropy from a CSPRNG, so
 * there is no dictionary to attack and no benefit to a slow hash — while a slow hash
 * on every single request would be a real cost.
 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toAuthUser(user: User): AuthUser {
  // Explicit field selection rather than object spread: passwordHash must never
  // reach a request object, and a spread would carry it along silently if the
  // model gains fields later.
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    locale: user.locale,
  };
}

/**
 * Issues a new session. Returns the raw token exactly once — it is never recoverable
 * afterwards, because only its hash is stored.
 */
export async function createSession(
  userId: string,
  context: SessionContextInfo,
): Promise<{ token: string; session: Session }> {
  const token = randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
  const now = Date.now();

  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(now + sessionTtlMs),
      absoluteExpiresAt: new Date(now + sessionAbsoluteTtlMs),
      userAgent: context.userAgent?.slice(0, 500) ?? null,
      ip: context.ip ?? null,
    },
  });

  return { token, session };
}

/**
 * Validates a token from a cookie. Returns null for every failure mode rather than
 * distinguishing them — a caller cannot learn whether a token was unknown, expired or
 * revoked, and does not need to.
 *
 * The sliding expiry is refreshed here, but only when it has drifted by more than
 * SESSION_TOUCH_INTERVAL_MS. Without that guard every request would issue an UPDATE.
 */
export async function validateSession(token: string): Promise<ValidatedSession | null> {
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!session) return null;

  const now = new Date();

  if (session.revokedAt !== null) return null;
  if (session.expiresAt <= now) return null;
  // The hard ceiling. A session that is used constantly still dies here.
  if (session.absoluteExpiresAt <= now) return null;

  // A password change invalidates every session issued before it. This is what makes
  // "change my password" a working remedy for a suspected compromise, without needing
  // to enumerate and delete sessions.
  if (session.createdAt < session.user.passwordChangedAt) return null;

  const staleness = now.getTime() - session.lastUsedAt.getTime();
  if (staleness > SESSION_TOUCH_INTERVAL_MS) {
    const slidTo = new Date(now.getTime() + sessionTtlMs);
    // Never slide past the absolute ceiling.
    const expiresAt = slidTo < session.absoluteExpiresAt ? slidTo : session.absoluteExpiresAt;

    await prisma.session.update({
      where: { id: session.id },
      data: { lastUsedAt: now, expiresAt },
    });
  }

  return { user: toAuthUser(session.user), session };
}

export async function revokeSession(sessionId: string, userId: string): Promise<boolean> {
  // Scoped by userId so one user can never revoke another's session by guessing an id.
  const result = await prisma.session.updateMany({
    where: { id: sessionId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count > 0;
}

export async function revokeSessionByToken(token: string): Promise<void> {
  await prisma.session.updateMany({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Revokes every session for a user, optionally sparing the one making the request. */
export async function revokeAllSessions(
  userId: string,
  exceptSessionId?: string,
): Promise<number> {
  const result = await prisma.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId !== undefined && { id: { not: exceptSessionId } }),
    },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export interface SessionSummary {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}

/** The "where am I logged in" list. Never exposes tokenHash. */
export async function listActiveSessions(
  userId: string,
  currentSessionId: string,
): Promise<SessionSummary[]> {
  const sessions = await prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
    select: {
      id: true,
      userAgent: true,
      ip: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
    },
  });

  return sessions.map((session) => ({
    ...session,
    isCurrent: session.id === currentSessionId,
  }));
}

/**
 * Housekeeping: drops rows that can no longer authenticate anything. Safe to call at
 * any time; retained only so the table does not grow without bound.
 */
export async function purgeDeadSessions(): Promise<number> {
  const result = await prisma.session.deleteMany({
    where: {
      OR: [
        { absoluteExpiresAt: { lte: new Date() } },
        { revokedAt: { lte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
      ],
    },
  });
  return result.count;
}

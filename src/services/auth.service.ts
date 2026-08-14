import { AuditAction } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import type { AuthUser } from '../types/express.js';
import { appError, type GlobalError } from '../utils/globalError.js';
import { burnPasswordVerifyTime, hashPassword, verifyPassword } from '../utils/password.js';
import { recordAudit } from './audit.service.js';
import {
  createSession,
  revokeAllSessions,
  type SessionContextInfo,
} from './session.service.js';

/**
 * Authentication.
 *
 * Two protections work together against credential guessing:
 *
 *  • **Per-IP rate limiting** (middlewares/rateLimit.ts) caps how fast one network
 *    location can try.
 *  • **Per-account lockout** (here) caps how many failures one account tolerates,
 *    regardless of how many addresses the attempts come from.
 *
 * Either alone leaves a gap; together they cover both a distributed attack on one
 * account and one host spraying many.
 */

// Note: every login failure raises AUTH_INVALID_CREDENTIALS, whatever the real cause.
// Distinguishing "no such email" from "wrong password" would let an attacker enumerate
// accounts — see burnPasswordVerifyTime() for the timing half of the same defence.

export interface LoginResult {
  user: AuthUser;
  token: string;
  sessionId: string;
}

function lockoutError(lockedUntil: Date): GlobalError {
  const minutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60_000));
  return appError('AUTH_ACCOUNT_LOCKED', { minutes });
}

export async function login(
  email: string,
  password: string,
  context: SessionContextInfo,
): Promise<LoginResult> {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

  if (!user) {
    // Hash a throwaway value so an unknown email costs the same time as a known one.
    // Without this, response latency alone enumerates valid accounts.
    await burnPasswordVerifyTime();
    await recordAudit({
      action: AuditAction.LOGIN_FAILED,
      entity: 'User',
      ip: context.ip,
      userAgent: context.userAgent,
    });
    throw appError('AUTH_INVALID_CREDENTIALS');
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw lockoutError(user.lockedUntil);
  }

  const passwordMatches = await verifyPassword(user.passwordHash, password);

  if (!passwordMatches) {
    await registerFailedAttempt(user.id, user.failedAttempts, context);
    throw appError('AUTH_INVALID_CREDENTIALS');
  }

  // Clear the failure counter and unlock. Doing this on success means a legitimate
  // user who eventually remembers their password is not left locked out.
  await prisma.user.update({
    where: { id: user.id },
    data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() },
  });

  const { token, session } = await createSession(user.id, context);

  await recordAudit({
    userId: user.id,
    action: AuditAction.LOGIN,
    entity: 'User',
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return {
    user: { id: user.id, email: user.email, name: user.name, locale: user.locale },
    token,
    sessionId: session.id,
  };
}

async function registerFailedAttempt(
  userId: string,
  currentFailures: number,
  context: SessionContextInfo,
): Promise<void> {
  const attempts = currentFailures + 1;
  const shouldLock = attempts >= env.LOGIN_MAX_ATTEMPTS;

  await prisma.user.update({
    where: { id: userId },
    data: {
      failedAttempts: attempts,
      ...(shouldLock && {
        lockedUntil: new Date(Date.now() + env.LOGIN_LOCKOUT_MINUTES * 60_000),
        // Reset the counter alongside the lock, so the next lockout needs another
        // full run of failures rather than triggering on the very next mistake.
        failedAttempts: 0,
      }),
    },
  });

  await recordAudit({
    userId,
    action: AuditAction.LOGIN_FAILED,
    entity: 'User',
    entityId: userId,
    ip: context.ip,
    userAgent: context.userAgent,
  });
}

/**
 * Changes the password and rotates the session.
 *
 * Every existing session is revoked — including the caller's — and a fresh one is
 * issued in its place. Two reasons this is right rather than merely convenient:
 *
 *  • `validateSession` rejects any session created before `passwordChangedAt`, so
 *    sparing the current session would not work anyway; it would be invalidated by
 *    that check on the very next request.
 *  • Rotating the session identifier after a credential change is the standard
 *    defence against session fixation.
 *
 * The caller must set the returned token as the new session cookie.
 */
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  context: SessionContextInfo,
): Promise<{ signedOutSessions: number; token: string; sessionId: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw appError('AUTH_REQUIRED');

  const matches = await verifyPassword(user.passwordHash, currentPassword);
  if (!matches) {
    throw appError('AUTH_CURRENT_PASSWORD_INCORRECT');
  }

  if (await verifyPassword(user.passwordHash, newPassword)) {
    throw appError('AUTH_PASSWORD_UNCHANGED');
  }

  const passwordHash = await hashPassword(newPassword);
  const now = new Date();

  await prisma.user.update({
    where: { id: userId },
    // passwordChangedAt is the backstop: validateSession rejects anything issued
    // before it, so even a session missed by the revocation below cannot survive.
    data: { passwordHash, passwordChangedAt: now, failedAttempts: 0, lockedUntil: null },
  });

  // Revoke everything, then mint a fresh session. Order matters — creating first
  // would revoke the new session immediately.
  const revokedCount = await revokeAllSessions(userId);
  const { token, session } = await createSession(userId, context);

  await recordAudit({
    userId,
    action: AuditAction.PASSWORD_CHANGE,
    entity: 'User',
    entityId: userId,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  // The caller's own session is in revokedCount but is not a device being signed
  // out from their point of view — they are still here, just re-keyed.
  return {
    signedOutSessions: Math.max(0, revokedCount - 1),
    token,
    sessionId: session.id,
  };
}

export async function updateLocale(userId: string, locale: string): Promise<AuthUser> {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { locale },
    select: { id: true, email: true, name: true, locale: true },
  });
  return user;
}

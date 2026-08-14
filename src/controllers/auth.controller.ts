import type { Request } from 'express';
import { clearCookieOptions, sessionCookieOptions, sessionTtlMs } from '../config/cookie.js';
import { env } from '../config/env.js';
import { issueCsrfToken } from '../middlewares/csrf.js';
import { extractSessionToken, requireUser } from '../middlewares/protect.js';
import * as authService from '../services/auth.service.js';
import * as sessionService from '../services/session.service.js';
import type {
  ChangePasswordInput,
  LoginInput,
  UpdateLocaleInput,
} from '../validators/auth.validator.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';
import { appError } from '../utils/globalError.js';

/**
 * Auth endpoints. Controllers stay thin: read the request, call a service, shape the
 * response. All the rules live in services/auth.service.ts.
 */

/** Client details recorded against a session, for the "where am I logged in" list. */
function sessionContext(req: Request): sessionService.SessionContextInfo {
  return {
    userAgent: req.get('user-agent'),
    // req.ip is only trustworthy because app.ts sets `trust proxy` to a fixed hop count.
    ip: req.ip,
  };
}

/**
 * Issues a CSRF token. The frontend calls this before its first mutation, and again
 * after login. Public — a token is worthless without a session, and the client needs
 * one in order to submit the login form itself.
 */
export const getCsrfToken = asyncErrorHandler((_req, res) => {
  const token = issueCsrfToken(res);
  sendSuccess(res, { data: { csrfToken: token } });
  return Promise.resolve();
});

export const login = asyncErrorHandler(async (req, res) => {
  const { email, password } = req.body as LoginInput;

  const result = await authService.login(email, password, sessionContext(req));

  res.cookie(env.sessionCookieName, result.token, sessionCookieOptions(sessionTtlMs));
  // Rotate the CSRF token on login. Reusing the pre-login token would leave a value
  // an attacker may have observed valid for the authenticated session.
  const csrfToken = issueCsrfToken(res);

  sendSuccess(res, {
    message: 'Signed in successfully',
    data: { user: result.user, csrfToken },
  });
});

export const logout = asyncErrorHandler(async (req, res) => {
  const token = extractSessionToken(req);

  if (token) {
    await sessionService.revokeSessionByToken(token);
  }

  // Clearing must use the same attributes the cookie was set with, or the browser
  // keeps the original and logout silently does nothing.
  res.clearCookie(env.sessionCookieName, clearCookieOptions());
  res.clearCookie(env.csrfCookieName, clearCookieOptions());

  sendSuccess(res, { message: 'Signed out successfully' });
});

export const getMe = asyncErrorHandler((req, res) => {
  const { user } = requireUser(req);
  sendSuccess(res, { data: { user } });
  return Promise.resolve();
});

export const updateLocale = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const { locale } = req.body as UpdateLocaleInput;

  const updated = await authService.updateLocale(user.id, locale);
  sendSuccess(res, { message: 'Language updated', data: { user: updated } });
});

export const changePassword = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const { currentPassword, newPassword } = req.body as ChangePasswordInput;

  const { signedOutSessions, token } = await authService.changePassword(
    user.id,
    currentPassword,
    newPassword,
    sessionContext(req),
  );

  // The old session was revoked as part of the change, so the caller must be given
  // its replacement or they would be signed out by their own password change.
  res.cookie(env.sessionCookieName, token, sessionCookieOptions(sessionTtlMs));
  const csrfToken = issueCsrfToken(res);

  sendSuccess(res, {
    message:
      signedOutSessions > 0
        ? `Password changed. ${String(signedOutSessions)} other device${signedOutSessions === 1 ? ' was' : 's were'} signed out.`
        : 'Password changed successfully',
    data: { signedOutSessions, csrfToken },
  });
});

export const listSessions = asyncErrorHandler(async (req, res) => {
  const { user, sessionId } = requireUser(req);
  const sessions = await sessionService.listActiveSessions(user.id, sessionId);
  sendSuccess(res, { data: { sessions } });
});

export const revokeSession = asyncErrorHandler(async (req, res) => {
  const { user, sessionId } = requireUser(req);
  const targetId = req.params['id'];

  if (targetId === undefined) throw appError('SESSION_NOT_FOUND');

  // Revoking the current session is really a logout — do the full job, including
  // clearing the cookies, so the client is not left holding a dead session.
  if (targetId === sessionId) {
    await sessionService.revokeSession(targetId, user.id);
    res.clearCookie(env.sessionCookieName, clearCookieOptions());
    res.clearCookie(env.csrfCookieName, clearCookieOptions());
    sendSuccess(res, { message: 'Signed out successfully' });
    return;
  }

  const revoked = await sessionService.revokeSession(targetId, user.id);
  if (!revoked) throw appError('SESSION_NOT_FOUND');

  sendSuccess(res, { message: 'Session signed out' });
});

export const revokeAllOtherSessions = asyncErrorHandler(async (req, res) => {
  const { user, sessionId } = requireUser(req);
  const count = await sessionService.revokeAllSessions(user.id, sessionId);

  sendSuccess(res, {
    message: `${String(count)} other session${count === 1 ? '' : 's'} signed out`,
    data: { revokedSessions: count },
  });
});

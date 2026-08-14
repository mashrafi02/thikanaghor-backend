import { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';
import { csrfProtection } from '../middlewares/csrf.js';
import { protect } from '../middlewares/protect.js';
import { loginRateLimit } from '../middlewares/rateLimit.js';
import { validate } from '../middlewares/validate.js';
import {
  changePasswordSchema,
  loginSchema,
  sessionIdParamSchema,
  updateLocaleSchema,
} from '../validators/auth.validator.js';

const router: Router = Router();

/**
 * Middleware order per route:
 *
 *   rate limit → protect → CSRF → validate → controller
 *
 * Rate limiting first, so a flood is turned away before anything else runs.
 *
 * Then `protect` before CSRF on authenticated routes. Security is identical either
 * way — a genuine cross-site forgery arrives *with* the victim's session cookie, so
 * it passes `protect` regardless and CSRF is what stops it. The order only decides
 * what a logged-out user sees, and "401, please log in" is far more useful to the
 * client than "403, refresh the page". Public routes (login, logout) have no
 * `protect` to run, so CSRF is their first real check.
 */

// ── public ───────────────────────────────────────────────────────────────────

/** The frontend fetches this before its first mutation, including login itself. */
router.get('/csrf', authController.getCsrfToken);

router.post(
  '/login',
  loginRateLimit,
  csrfProtection,
  validate({ body: loginSchema }),
  authController.login,
);

/** Not behind `protect`: logging out with an already-dead session must still clear
 *  the cookies rather than 401, or the client can get stuck. */
router.post('/logout', csrfProtection, authController.logout);

// ── authenticated ────────────────────────────────────────────────────────────

router.get('/me', protect, authController.getMe);

router.patch(
  '/locale',
  protect,
  csrfProtection,
  validate({ body: updateLocaleSchema }),
  authController.updateLocale,
);

router.patch(
  '/password',
  loginRateLimit,
  protect,
  csrfProtection,
  validate({ body: changePasswordSchema }),
  authController.changePassword,
);

router.get('/sessions', protect, authController.listSessions);

router.delete('/sessions', protect, csrfProtection, authController.revokeAllOtherSessions);

router.delete(
  '/sessions/:id',
  protect,
  csrfProtection,
  validate({ params: sessionIdParamSchema }),
  authController.revokeSession,
);

export default router;

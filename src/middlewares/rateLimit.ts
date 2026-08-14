import rateLimit, { MemoryStore, type Options } from 'express-rate-limit';
import { env } from '../config/env.js';
import { RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_MS } from '../config/constants.js';
import { appError } from '../utils/globalError.js';

/**
 * Rate limiting.
 *
 * The in-memory store is the right call here and not a shortcut: this is a
 * single-instance service for one user, so there is no second process whose counters
 * would need sharing. If it is ever scaled horizontally these become per-instance and
 * a shared store (Redis) is required — noted so that is a decision, not a surprise.
 *
 * Correct client IPs depend on TRUST_PROXY being set for the Render/Vercel proxy.
 * With it wrong, every request appears to come from one address and a single client
 * can exhaust the limit for everyone.
 */

/**
 * Stores are constructed explicitly rather than left implicit, so the test suite can
 * clear them between cases. Counters are per-process and would otherwise accumulate
 * across every test in a file, causing unrelated assertions to fail with a 429.
 */
const generalStore = new MemoryStore();
const loginStore = new MemoryStore();

const shared: Partial<Options> = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // Route through the global error handler so throttled responses use the same
  // envelope as everything else.
  handler: (_req, _res, next) => {
    next(appError('RATE_LIMITED', { minutes: Math.round(RATE_LIMIT_WINDOW_MS / 60000) }));
  },
};

/** Broad limit for the whole API. Generous — it is a backstop, not a policy. */
export const generalRateLimit = rateLimit({
  ...shared,
  store: generalStore,
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMIT_MAX_REQUESTS,
  // Health checks are polled by the platform and would otherwise eat the budget.
  skip: (req) => req.path === '/api/health',
});

/**
 * Tight limit on credential submission, keyed by IP.
 *
 * This is the network-level guard. It works alongside the per-account lockout in
 * auth.service.ts, which is keyed by email — together they cover both an attacker
 * hammering one account from many IPs and one IP spraying many accounts.
 */
export const loginRateLimit = rateLimit({
  ...shared,
  store: loginStore,
  windowMs: env.LOGIN_LOCKOUT_MINUTES * 60 * 1000,
  limit: env.LOGIN_MAX_ATTEMPTS * 2,
  // A correct password should not count against the limit.
  skipSuccessfulRequests: true,
  handler: (_req, _res, next) => {
    next(appError('RATE_LIMITED', { minutes: env.LOGIN_LOCKOUT_MINUTES }));
  },
});

/**
 * Clears all rate-limit counters.
 *
 * Exists for the test suite: counters live in process memory and would otherwise
 * carry over between test cases, so an unrelated assertion would fail with a 429
 * depending on how many tests ran before it. Not wired to any route.
 */
export async function resetRateLimits(): Promise<void> {
  await generalStore.resetAll();
  await loginStore.resetAll();
}
